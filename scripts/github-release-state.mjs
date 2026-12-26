import { spawnSync } from 'node:child_process';
import { printUntrusted } from './github-actions-log.mjs';

/** Return exists, incomplete, missing, or unknown; only gh's explicit not-found response is missing. */
export function githubReleaseState(tag, repository = process.env.GITHUB_REPOSITORY) {
  const args = ['release', 'view', tag, '--json', 'tagName,isDraft,isPrerelease,assets'];
  if (repository) args.push('--repo', repository);
  const result = spawnSync('gh', args, { encoding: 'utf8' });
  if (result.status === 0) {
    const page = JSON.parse(result.stdout);
    if (page.tagName !== tag) throw new Error('GitHub release tag mismatch');
    const complete = ['', '-sources', '-javadoc'].every(suffix =>
      page.assets.some(asset => asset.name === `my-package-${tag.slice(1)}${suffix}.jar` &&
        asset.state === 'uploaded' && Number.isSafeInteger(asset.size) && asset.size > 0));
    return complete && page.isDraft === false && page.isPrerelease === isPrereleaseTag(tag) ? 'exists' : 'incomplete';
  }
  if (result.status === 1 && result.stderr?.trim() === 'release not found') return 'missing';

  console.warn(`::warning::Could not determine whether GitHub release ${tag} exists; skipping recovery.`);
  if (process.env.RELEASE_DEBUG === '1') {
    printUntrusted(result.error?.message || result.stderr || `gh exited with status ${result.status}`);
  }
  return 'unknown';
}

/** Keep versions safe for tag names, command arguments, and GitHub output files. */
export function validateReleaseVersion(version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid release version in project configuration`);
  }
  return version;
}

// Hyphens in SemVer build metadata do not indicate a prerelease.
export function isPrereleaseTag(tag) {
  return tag.split('+')[0].includes('-');
}
