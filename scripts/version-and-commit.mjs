#!/usr/bin/env node
/**
 * Version and commit script for CI/CD releases.
 *
 * This script handles the complete release workflow:
 * 1. Collects changelog from changesets
 * 2. Determines version bump from changesets (or uses provided bump type)
 * 3. Bumps version in pom.xml and Java source
 * 4. Commits changes
 * 5. Creates a git tag
 * 6. Pushes to remote
 *
 * Usage:
 *   # Changeset mode (auto-determines bump type from changesets)
 *   bun scripts/version-and-commit.mjs --mode changeset
 *
 *   # Instant mode (manual bump type)
 *   bun scripts/version-and-commit.mjs --mode instant --bump-type <major|minor|patch>
 *
 *   # Legacy mode (same as instant)
 *   bun scripts/version-and-commit.mjs --bump-type <major|minor|patch>
 */

import { getCurrentVersion, updatePomVersion, projectVersion } from './project-version.mjs';
import { parseArgs as parseCommandLine } from 'node:util';

import { readFileSync, writeFileSync, appendFileSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { execSync, execFileSync } from 'child_process';
import { githubReleaseState, validateReleaseVersion } from './github-release-state.mjs';

// Package name - update this when forking the template
const PACKAGE_NAME = 'my-package';

// Bump type priority (higher number = higher priority)
const BUMP_PRIORITY = {
  patch: 1,
  minor: 2,
  major: 3,
};

/**
 * Parse command line arguments.
 */
function parseArgs() {
  const { values } = parseCommandLine({
    options: {
      mode: { type: 'string', default: 'instant' },
      'bump-type': { type: 'string' },
    },
  });
  const mode = values.mode;
  const bumpType = values['bump-type'];

  return { mode, bumpType };
}

/**
 * Execute a shell command.
 * @param {string} command - Command to execute
 * @param {object} options - execSync options
 * @returns {string} Command output
 */
function exec(command, options = {}) {
  console.log(`$ ${command}`);
  return execSync(command, { encoding: 'utf-8', ...options }).trim();
}

/**
 * Find changeset files.
 * @param {string} changesetDir - Path to .changeset directory
 * @returns {string[]} Array of changeset file paths
 */
function findChangesets(changesetDir) {
  if (!existsSync(changesetDir)) {
    return [];
  }

  return readdirSync(changesetDir)
    .filter((file) =>
      file.endsWith('.md') &&
      file !== 'README.md'
    )
    .map((file) => join(changesetDir, file));
}

/**
 * Determine bump type from changesets.
 * @param {string[]} changesetPaths - Array of changeset file paths
 * @returns {string|null} Highest priority bump type or null if no valid changesets
 */
function determineBumpType(changesetPaths) {
  let highestType = null;

  for (const filePath of changesetPaths) {
    const content = readFileSync(filePath, 'utf-8').replace(/\r\n/g, '\n');

    // Match frontmatter
    const frontmatterMatch = content.match(/^---\n([\s\S]*?)\n---/);
    if (!frontmatterMatch) continue;

    const frontmatter = frontmatterMatch[1];

    // Extract bump type
    const versionTypeRegex = new RegExp(
      `^['"]${PACKAGE_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]:\\s+(major|minor|patch)`,
      'm'
    );
    const versionTypeMatch = frontmatter.match(versionTypeRegex);

    if (versionTypeMatch) {
      const type = versionTypeMatch[1];
      if (!highestType || BUMP_PRIORITY[type] > BUMP_PRIORITY[highestType]) {
        highestType = type;
      }
    }
  }

  return highestType;
}

/**
 * Bump version according to semantic versioning.
 * @param {string} version - Current version
 * @param {string} bumpType - Type of bump
 * @returns {string} New version
 */
function bumpVersion(version, bumpType) {
  const parts = version.split('.').map(Number);
  let [major, minor, patch] = parts;

  switch (bumpType) {
    case 'major':
      major++;
      minor = 0;
      patch = 0;
      break;
    case 'minor':
      minor++;
      patch = 0;
      break;
    case 'patch':
      patch++;
      break;
  }

  return `${major}.${minor}.${patch}`;
}

/**
 * Update version in Java source file.
 * @param {string} javaPath - Path to Java file
 * @param {string} oldVersion - Current version
 * @param {string} newVersion - New version
 */
function updateJavaVersion(javaPath, oldVersion, newVersion) {
  if (!existsSync(javaPath)) {
    console.log(`Java source file not found: ${javaPath}`);
    return;
  }

  let content = readFileSync(javaPath, 'utf-8');
  content = content.replace(
    new RegExp(`VERSION = "${oldVersion.replace(/\./g, '\\.')}"`, 'g'),
    `VERSION = "${newVersion}"`
  );
  writeFileSync(javaPath, content);
  console.log(`Updated Java source: ${oldVersion} -> ${newVersion}`);
}

/**
 * Check if a git tag exists.
 * @param {string} tag - Tag name
 * @returns {boolean} True if tag exists
 */
function tagExists(tag) {
  try {
    execFileSync('git', ['rev-parse', '--verify', `refs/tags/${tag}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Set GitHub Actions output.
 * @param {string} name - Output name
 * @param {string} value - Output value
 */
function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
    console.log(`Set output: ${name}=${value}`);
  }
}

/**
 * Main function.
 */
async function main() {
  const { mode, bumpType: providedBumpType } = parseArgs();
  const projectRoot = process.cwd();
  const pomPath = join(projectRoot, 'pom.xml');
  const changesetDir = join(projectRoot, '.changeset');
  const source = 'src/main/java/com/linkfoundation/mypackage/MyPackage.java';
  const javaPath = join(projectRoot, source);

  let bumpType = providedBumpType;

  // In changeset mode, determine bump type from changesets
  if (mode === 'changeset') {
    const changesets = findChangesets(changesetDir);

    if (changesets.length === 0) {
      const currentVersion = validateReleaseVersion(getCurrentVersion(pomPath));
      const tag = `v${currentVersion}`;
      const state = githubReleaseState(tag);
      const recover = ['missing', 'incomplete'].includes(state) && tagExists(tag);
      if (recover) {
        if (projectVersion(exec(`git show refs/tags/${tag}:pom.xml`)).value !== currentVersion) {
          throw new Error('Recovery tag version mismatch');
        }
        console.log(`Recovering missing or incomplete GitHub release ${tag} without a version bump.`);
      } else if (state === 'missing') {
        console.warn(`::warning::GitHub release ${tag} is missing, but its tag does not exist; skipping recovery.`);
      } else {
        console.log(`No changesets found. GitHub release ${tag}: ${state}.`);
      }
      setOutput('released', String(recover));
      setOutput('skip_bump', String(recover));
      setOutput('already_released', String(state === 'exists'));
      setOutput('new_version', currentVersion);
      return;
    }

    console.log(`Found ${changesets.length} changeset(s)`);

    bumpType = determineBumpType(changesets);
    if (!bumpType) {
      console.error('Error: Could not determine bump type from changesets');
      process.exit(1);
    }

    console.log(`Determined bump type: ${bumpType}`);
  }

  // Validate bump type
  if (!bumpType || !['major', 'minor', 'patch'].includes(bumpType)) {
    console.error('Usage: version-and-commit.mjs --bump-type <major|minor|patch>');
    console.error('   or: version-and-commit.mjs --mode changeset');
    process.exit(1);
  }

  // Get current and new versions
  const currentVersion = validateReleaseVersion(getCurrentVersion(pomPath));
  const newVersion = bumpVersion(currentVersion, bumpType);
  const tag = `v${newVersion}`;

  console.log(`\nVersion bump: ${currentVersion} -> ${newVersion} (${bumpType})`);

  // Check if this version was already released
  if (tagExists(tag)) {
    throw new Error(`Unexpected existing tag ${tag}`);
  }
  const parent = exec('git rev-parse HEAD');
  const expected = new Set(['pom.xml', 'CHANGELOG.md', source,
    ...findChangesets(changesetDir).map(file => file.slice(projectRoot.length + 1)),
    ...exec('git ls-files --deleted .changeset').split('\n').filter(file => /^\.changeset\/(?!README)[^/]+\.md$/.test(file))]);
  updatePomVersion(pomPath, currentVersion, newVersion);
  updateJavaVersion(javaPath, currentVersion, newVersion);

  // Collect changelog (which will delete changesets)
  const collectScript = join(projectRoot, 'scripts/collect-changelog.mjs');
  if (existsSync(collectScript)) {
    execFileSync('node', [collectScript, '--version', newVersion], { stdio: 'inherit' });
  }
  exec('git config user.name "github-actions[bot]"');
  exec('git config user.email "github-actions[bot]@users.noreply.github.com"');

  // Stage changes
  exec('git add pom.xml CHANGELOG.md .changeset/');
  exec(`git add ${source}`);

  // Commit
  const commitMessage = `chore: release v${newVersion}`;
  exec(`git commit -m "${commitMessage}"`);

  // Create tag
  const generated = exec('git rev-parse HEAD');
  console.log(`Release parent ${parent}, generated commit ${generated}`);
  const changed = exec(`git diff --name-only ${parent} ${generated}`).split('\n');
  if (exec('git show -s --format=%P HEAD') !== parent || changed.some(file => !expected.has(file)) ||
      !changed.includes('pom.xml') || projectVersion(exec('git show HEAD:pom.xml')).value !== newVersion ||
      (!changed.includes(source) || !exec(`git show HEAD:${source}`).includes(`VERSION = "${newVersion}"`))) {
    throw new Error('Invalid generated release commit');
  }
  execFileSync('./mvnw', ['clean', 'verify', '-B'], { stdio: 'inherit' });
  exec('git diff --exit-code HEAD');
  exec(`git tag -a ${tag} ${generated} -m "Release ${newVersion}"`);
  if (exec(`git rev-parse refs/tags/${tag}^{}`) !== generated || exec('git rev-parse HEAD') !== generated) {
    throw new Error('Release tag mismatch');
  }
  exec(`git push --atomic origin HEAD refs/tags/${tag}`);
  setOutput('released', 'true');
  setOutput('skip_bump', 'false');
  setOutput('new_version', newVersion);
  setOutput('bump_type', bumpType);

  console.log(`\nRelease ${newVersion} complete!`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
