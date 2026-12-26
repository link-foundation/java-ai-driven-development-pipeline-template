#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { githubReleaseState, isPrereleaseTag, validateReleaseVersion } from './github-release-state.mjs';

// The workflow has already compared the downloaded JARs with the local build.
const tag = process.argv[2];
if (!tag?.startsWith('v')) throw new Error('Expected a version tag');
validateReleaseVersion(tag.slice(1));
const args = ['release', 'edit', tag, '--draft=false', `--prerelease=${isPrereleaseTag(tag)}`];
if (process.env.GITHUB_REPOSITORY) args.push('--repo', process.env.GITHUB_REPOSITORY);
execFileSync('gh', args, { stdio: 'inherit' });
if (githubReleaseState(tag) !== 'exists') {
  throw new Error(`Could not verify published GitHub release ${tag}`);
}
