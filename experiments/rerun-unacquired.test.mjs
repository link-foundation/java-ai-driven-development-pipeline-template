#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { decide, escapeCommandData, run, unacquiredJobs } from '../scripts/rerun-unacquired.mjs';

const NOT_ACQUIRED = 'The job was not acquired by Runner of type hosted even after multiple attempts';
// Shapes taken from link-foundation/links-notation run 41477660740, attempt 1.
const unacquired = { id: 1, name: 'Test (Java 27.0.1, macos-26)', conclusion: 'cancelled', runner_name: '', steps: [] };
const realFailure = { id: 2, name: 'Test (Java 27.0.1, ubuntu-26.04)', conclusion: 'failure', runner_name: 'GitHub Actions 7', steps: [{ name: 'Run tests' }] };
const concurrencyCancelled = { id: 3, name: 'Lint & Format', conclusion: 'cancelled', runner_name: '', steps: [] };
const skipped = { id: 4, name: 'Build Package', conclusion: 'skipped', runner_name: '', steps: [] };

test('only jobs with no runner, no steps, and the not-acquired annotation qualify', () => {
  const annotations = new Map([[1, [NOT_ACQUIRED]], [2, [NOT_ACQUIRED]], [3, ['Canceling since a higher priority waiting request exists']]]);
  assert.deepEqual(unacquiredJobs([unacquired, realFailure, concurrencyCancelled, skipped], annotations), ['Test (Java 27.0.1, macos-26)']);
  assert.deepEqual(unacquiredJobs([{ ...unacquired, conclusion: 'failure' }], annotations), ['Test (Java 27.0.1, macos-26)']);
});

test('reruns at most twice, then gives up', () => {
  assert.equal(decide([], 1), 'nothing');
  assert.equal(decide(['macos'], 1), 'rerun');
  assert.equal(decide(['macos'], 2), 'rerun');
  assert.equal(decide(['macos'], 3), 'give-up');
});

const live = {
  id: 42, workflow_id: 7, head_branch: 'fix/a&b', event: 'pull_request',
  status: 'completed', conclusion: 'failure', run_attempt: 1,
};
const gate = {
  id: 5, name: 'pipeline-status', conclusion: 'failure', runner_name: 'hosted',
  steps: [{ name: 'Require all applicable checks', conclusion: 'failure' }],
};
const diagnostic = 'A pipeline prerequisite failed or was cancelled.';

function fakeApi(jobs, annotations, { pages, current = live, latest = current } = {}) {
  jobs = jobs.map(job => ({ status: 'completed', ...job }));
  const calls = [];
  const api = args => {
    calls.push(args);
    const path = args.find(arg => arg.startsWith('repos/'));
    if (args[0] === 'run') return '';
    if (path.includes('/jobs')) return JSON.stringify(pages ?? [{ total_count: jobs.length, jobs }]);
    if (path === 'repos/o/r/actions/runs/42') return JSON.stringify(current);
    if (path === 'repos/o/r/actions/workflows/7/runs?branch=fix%2Fa%26b&event=pull_request&per_page=1') {
      return JSON.stringify({ workflow_runs: [latest] });
    }
    const id = Number(path.match(/check-runs\/(\d+)\//)[1]);
    return JSON.stringify([(annotations[id] || []).map(message => ({ message }))]);
  };
  return { api, calls };
}

test('reruns failed jobs once a runner was not acquired', () => {
  const { api, calls } = fakeApi([unacquired, skipped], { 1: [NOT_ACQUIRED] });
  const lines = [];
  const summaries = [];
  assert.equal(run({ repository: 'o/r', runId: 42, attempt: 1, api, log: line => lines.push(line), summary: text => summaries.push(text) }), 0);
  assert.deepEqual(calls.at(-1), ['run', 'rerun', '42', '--failed', '--repo', 'o/r']);
  assert.match(lines.at(-1), /^::warning title=Hosted runner not acquired::Test \(Java 27.0.1, macos-26\)/);
  assert.match(summaries[0], /infrastructure failure, not a code failure/);
});

test('never reruns a run whose jobs ran and failed', () => {
  const { api, calls } = fakeApi([realFailure, concurrencyCancelled], { 3: ['Canceling since a higher priority waiting request exists'] });
  assert.equal(run({ repository: 'o/r', runId: 42, attempt: 1, api, log: () => {} }), 0);
  assert.ok(!calls.some(args => args[0] === 'run'));
  assert.ok(!calls.some(args => args.some(arg => arg.includes('check-runs/2/'))), 'jobs that ran are not even inspected');
});

test('fails with the manual command after the last attempt', () => {
  const { api, calls } = fakeApi([unacquired], { 1: [NOT_ACQUIRED] }, { current: { ...live, run_attempt: 3 } });
  const lines = [];
  assert.equal(run({ repository: 'o/r', runId: 42, attempt: 3, api, log: line => lines.push(line) }), 1);
  assert.ok(!calls.some(args => args[0] === 'run'));
  assert.match(lines.at(-1), /::error title=Hosted runner not acquired::.*gh run rerun 42 --failed --repo o\/r/);
});

test('job names cannot inject workflow commands', () => {
  assert.equal(escapeCommandData('a\n::error::x%'), 'a%0A::error::x%25');
});

function mutations(jobs, options, messages = []) {
  const { api, calls } = fakeApi(jobs, { 1: [NOT_ACQUIRED], 5: messages }, options);
  assert.equal(run({ repository: 'o/r', runId: 42, attempt: 1, api, log: () => {} }), 0);
  return calls.filter(args => args[0] === 'run');
}

test('a capacity failure cannot hide an independent failure or cancellation', () => {
  for (const other of [realFailure, concurrencyCancelled, { ...realFailure, conclusion: 'timed_out' },
    { ...realFailure, status: 'queued', conclusion: null }]) {
    assert.deepEqual(mutations([unacquired, other]), []);
  }
});

test('require complete pages with consistent counts and distinct positive job IDs', () => {
  const job = { ...unacquired, status: 'completed' };
  const first = { total_count: 2, jobs: [job] };
  const second = { total_count: 2, jobs: [{ ...skipped, status: 'completed' }] };
  for (const pages of [[first], [first, first], [first, { ...second, total_count: 1 }],
    [{ jobs: [job] }], [first, { ...second, jobs: [{ ...job, id: null }] }]]) {
    assert.deepEqual(mutations([], { pages }), []);
  }
  assert.equal(mutations([], { pages: [first, second] }).length, 1);
});

test('only the exact failed aggregate step with a prerequisite diagnostic is allowed', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  const aggregate = workflow.split('\n  pipeline-status:')[1];
  assert.ok(aggregate.includes(`- name: ${gate.steps[0].name}`));
  assert.ok(aggregate.includes(`::error::${diagnostic}`));
  assert.equal(mutations([unacquired, gate], {}, [diagnostic, 'Process completed with exit code 1.']).length, 1);
  assert.deepEqual(mutations([unacquired, gate], {}, ['Process completed with exit code 1.']), []);
  for (const other of [{ ...gate, name: 'tests' }, { ...gate, conclusion: 'cancelled' },
    { ...gate, steps: [{ name: 'Set up job', conclusion: 'failure' }] },
    { ...gate, steps: [...gate.steps, { name: 'Cleanup', conclusion: 'failure' }] }]) {
    assert.deepEqual(mutations([unacquired, other], {}, [diagnostic]), []);
  }
  assert.deepEqual(mutations([unacquired, gate, realFailure], {}, [diagnostic]), []);
});

test('check the live attempt and newest run for the workflow, branch and event before retrying', () => {
  for (const change of [{ run_attempt: 2 }, { status: 'in_progress' }, { conclusion: 'success' }, { id: 43 }]) {
    assert.deepEqual(mutations([unacquired], { current: { ...live, ...change } }), []);
    assert.deepEqual(mutations([unacquired], { latest: { ...live, ...change } }), []);
  }
  for (const change of [{ workflow_id: 8 }, { event: 'push' }, { head_branch: 'main' }]) {
    assert.deepEqual(mutations([unacquired], { latest: { ...live, ...change } }), []);
  }
  assert.equal(mutations([unacquired], { current: { ...live, conclusion: 'cancelled' } }).length, 1);
});
