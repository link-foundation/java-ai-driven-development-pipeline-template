#!/usr/bin/env node
/**
 * Re-run the failed jobs of a workflow run when the failure is a job that no hosted
 * runner ever picked up (issue #16).
 *
 * When GitHub cannot hand out a hosted runner (usually macOS arm64 under capacity
 * constraints), it gives up with "The job was not acquired by Runner of type hosted
 * even after multiple attempts". The job ends cancelled (sometimes failed) with no
 * steps and no runner, so no code ran, yet the build and release gates are skipped.
 *
 * Only these jobs trigger a re-run. The only other failure allowed is a
 * pipeline-status check reporting a failed or cancelled prerequisite.
 * `gh run rerun --failed` also re-runs the jobs that were skipped because of it, so
 * the build and release gates are evaluated again. After MAX_ATTEMPTS attempts the
 * script fails with the command a maintainer can run once capacity returns.
 *
 * Set CI_VERBOSE=true to print the annotations of every candidate job.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

export const NOT_ACQUIRED = 'was not acquired by Runner';
export const MAX_ATTEMPTS = 3;

/** A candidate never reached a runner: cancelled or failed, no steps, no runner name. */
export function isCandidate(job) {
  return ['cancelled', 'failure'].includes(job.conclusion) && (job.runner_name === '' || job.runner_name === null) &&
    !job.runner_id && Array.isArray(job.steps) && job.steps.length === 0;
}

/** Names of candidate jobs whose check-run annotations say no runner acquired them. */
export function unacquiredJobs(jobs, annotations) {
  return jobs
    .filter(job => isCandidate(job) && (annotations.get(job.id) || []).some(message => message.includes(NOT_ACQUIRED)))
    .map(job => job.name);
}

/** Return "rerun", "give-up", or "nothing" for the given attempt. */
export function decide(names, attempt, maxAttempts = MAX_ATTEMPTS) {
  if (!names.length) return 'nothing';
  return attempt < maxAttempts ? 'rerun' : 'give-up';
}

/** Escape text for a workflow command so job names cannot inject commands. */
export function escapeCommandData(value) {
  return String(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

function completeJobs(output) {
  const pages = JSON.parse(output);
  const count = pages[0]?.total_count;
  if (!Number.isSafeInteger(count) || count < 1 ||
      !pages.every(page => page?.total_count === count && Array.isArray(page.jobs))) return null;
  const jobs = pages.flatMap(page => page.jobs);
  if (jobs.length !== count || new Set(jobs.map(job => job?.id)).size !== count) return null;
  return jobs.every(job => Number.isSafeInteger(job?.id) && job.id > 0 && job.status === 'completed') ? jobs : null;
}

function isStatusFailure(job) {
  if (job.name !== 'pipeline-status' || job.conclusion !== 'failure' || !Array.isArray(job.steps)) return false;
  const failed = job.steps.filter(step => !['success', 'skipped'].includes(step.conclusion));
  return failed.length === 1 && failed[0].name === 'Require all applicable checks' && failed[0].conclusion === 'failure';
}

// --failed targets the live run, even when the triggering event is from an older attempt.
function stillCurrent(api, repository, runId, attempt) {
  const matches = run => run?.id === runId && run.run_attempt === attempt && run.status === 'completed' &&
    ['failure', 'cancelled'].includes(run.conclusion);
  const current = JSON.parse(api(['api', `repos/${repository}/actions/runs/${runId}`]));
  if (!matches(current) || !Number.isSafeInteger(current.workflow_id) || !current.head_branch || !current.event) return false;
  const query = new URLSearchParams({ branch: current.head_branch, event: current.event, per_page: 1 });
  const path = `repos/${repository}/actions/workflows/${current.workflow_id}/runs?${query}`;
  const latest = JSON.parse(api(['api', path])).workflow_runs?.[0];
  return matches(latest) && latest.workflow_id === current.workflow_id &&
    latest.head_branch === current.head_branch && latest.event === current.event;
}

export function run({ repository, runId, attempt, maxAttempts = MAX_ATTEMPTS, dryRun = false, verbose = false, api = gh, log = console.log, summary = () => {} }) {
  function skip(reason) {
    const message = `Attempt ${attempt} of run ${runId}: ${reason}. Skipping automatic retry.`;
    log(message);
    summary(message);
    return 0;
  }

  const jobs = completeJobs(api(['api', '--paginate', '--slurp', `repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`]));
  if (!jobs) return skip('incomplete or inconsistent job list');

  // GitHub retries every failed job together. Account for the entire attempt first.
  const annotations = new Map();
  const candidates = [];
  for (const job of jobs) {
    if (['success', 'skipped'].includes(job.conclusion)) continue;
    const candidate = isCandidate(job);
    if (!candidate && !isStatusFailure(job)) return skip(`unexplained result for job ${job.id}`);
    const pages = JSON.parse(api(['api', '--paginate', '--slurp', `repos/${repository}/check-runs/${job.id}/annotations?per_page=100`]));
    const messages = pages.flat().map(annotation => annotation.message || '');
    if (verbose) log(`${escapeCommandData(job.name)}: ${escapeCommandData(JSON.stringify(messages))}`);
    if (candidate) {
      candidates.push(job);
      annotations.set(job.id, messages);
    } else if (!messages.includes('A pipeline prerequisite failed or was cancelled.')) {
      return skip('unexplained pipeline-status failure');
    }
  }
  const names = unacquiredJobs(candidates, annotations);
  if (names.length !== candidates.length) return skip('unconfirmed runner acquisition failure');
  const verdict = decide(names, attempt, maxAttempts);
  if (verdict === 'nothing') return skip('no runner-acquisition failures');
  if (!stillCurrent(api, repository, runId, attempt)) return skip('attempt is no longer current');
  const listed = escapeCommandData(names.join(', '));
  const manual = `gh run rerun ${runId} --failed --repo ${repository}`;
  if (verdict === 'give-up') {
    log(`::error title=Hosted runner not acquired::${listed} found no hosted runner in ${attempt} attempts. GitHub runner capacity is outside this repository: re-run later with \`${manual}\`.`);
    summary(`:x: **Hosted runner not acquired** after ${attempt} attempts: ${listed}. This is an infrastructure failure, not a code failure. Re-run later with \`${manual}\`.`);
    return 1;
  }
  if (dryRun) return skip(`dry run for ${listed}`);
  log(`::warning title=Hosted runner not acquired::${listed} (attempt ${attempt}); re-running the failed jobs and the jobs that waited for them.`);
  summary(`:warning: **Hosted runner not acquired** in attempt ${attempt}: ${listed}. This is an infrastructure failure, not a code failure; the failed jobs were re-run.`);
  api(['run', 'rerun', String(runId), '--failed', '--repo', repository]);
  return 0;
}

function integer(name) {
  const value = Number(process.env[name]);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

if (import.meta.main) {
  try {
    const repository = process.env.REPOSITORY;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository || '')) throw new Error('REPOSITORY must be owner/name');
    process.exitCode = run({
      repository,
      runId: integer('RUN_ID'),
      attempt: integer('ATTEMPT'),
      maxAttempts: process.env.MAX_ATTEMPTS ? integer('MAX_ATTEMPTS') : MAX_ATTEMPTS,
      dryRun: process.argv.includes('--dry-run'),
      verbose: process.env.CI_VERBOSE === 'true',
      summary: text => {
        if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Runner acquisition\n\n${text}\n`);
      },
    });
  } catch (error) {
    console.error(`::error title=Runner acquisition check failed::${escapeCommandData(error.message)}`);
    process.exitCode = 1;
  }
}
