# Contributing to my-package

Thank you for your interest in contributing! This document provides guidelines and instructions for contributing to this project.

## Table of Contents

- [Development Setup](#development-setup)
- [Development Workflow](#development-workflow)
- [Code Standards](#code-standards)
- [Testing Guidelines](#testing-guidelines)
- [Changesets](#changesets)
- [Pull Request Process](#pull-request-process)
- [Release Process](#release-process)

## Development Setup

### Prerequisites

- **Java 27+**: Required for building and running the project
- **Maven 3.10.2+**: Build tool and dependency manager
- **Node.js 26.14.0+ or Bun 1.4.5**: For running CI/CD scripts
- **Git**: Version control
- **pre-commit** (optional): For automated pre-commit hooks

### Initial Setup

1. **Fork and clone the repository**:

   ```bash
   git clone https://github.com/YOUR_USERNAME/java-ai-driven-development-pipeline-template.git
   cd java-ai-driven-development-pipeline-template
   ```
2. **Verify Java and Maven versions**:

   ```bash
   java --version    # Should be 27.0.1.1+
   ./mvnw --version     # Should be 3.10.2+
   ```
3. **Install dependencies and build**:

   ```bash
   ./mvnw clean install
   ```
4. **Install pre-commit hooks** (optional but recommended):

   ```bash
   pip install pre-commit==4.7.0
   pre-commit install
   ```

## Development Workflow

### Creating a Feature Branch

```bash
git checkout -b feature/your-feature-name
```

### Making Changes

1. Make your code changes
2. Write or update tests
3. Run quality checks:

   ```bash
   # Format code
   ./mvnw spotless:apply

   # Run all checks
   ./mvnw verify

   # Or run individual checks
   ./mvnw spotless:check    # Format check
   ./mvnw spotbugs:check    # Static analysis
   ./mvnw test              # Unit tests
   ```
4. Create a changeset (see [Changesets](#changesets))
5. Commit your changes:

   ```bash
   git add .
   git commit -m "feat: add your feature description"
   ```

### Running Tests

```bash
# Run all tests
./mvnw test

# Run tests with coverage report
./mvnw test jacoco:report

# View coverage report
open target/site/jacoco/index.html
```

### Code Formatting

We use [Spotless](https://github.com/diffplug/spotless) with Google Java Format:

```bash
# Check formatting
./mvnw spotless:check

# Apply formatting
./mvnw spotless:apply
```

## Code Standards

### CI Tool Versions

Use explicit hosted runner images and exact stable action and Bun versions in
workflows. Actions may also use a full 40-character commit SHA with a trailing
`# vX.Y.Z` comment; the checker verifies that the tag resolves to that commit.
Actionlint also requires an image digest. Workflow policy tests reject runner
aliases and mutable tool pins. The dependency freshness check runs on PRs,
pushes to `main`, manual dispatches, and weekly; it checks action releases, the
Bun runtime, the Actionlint version and Docker image digest, and downloaded tools
such as OSV-Scanner (`OSV_SCANNER_VERSION` plus `OSV_SCANNER_SHA256`, compared with
the release asset digest). An outdated pin is reported as a warning and in the step
summary on every event, including pull requests, so upstream releases do not block
unrelated changes during
Dependabot's seven-day cooldown. Dependabot proposes action bumps. Mismatched
SHAs, digests or checksums and lookup errors always fail.

Keep every Maven plugin version in a `pom.xml` property and keep
`requireMavenVersion` a range, so Dependabot can bump plugins safely.

Spotless resolves its formatter dependencies in separate classpaths. Keep the
exact Maven artifact relocations in `.mvn/maven.config` in sync with those
classpaths when updating a formatter. The security workflow audits the resolved
plugin and formatter coordinates.

```bash
node --test scripts/*.test.mjs experiments/*.test.mjs
GH_TOKEN="$(gh auth token)" GITHUB_EVENT_NAME=pull_request node scripts/check-ci-dependencies.mjs
rm -f target/resolved-artifacts.txt
./mvnw dependency:list dependency:resolve-plugins -Prelease -DexcludeArtifactIds=maven-site-plugin -DoutputFile=target/resolved-artifacts.txt -DappendOutput=true -B -ntp
./mvnw spotless:check -B -ntp -X -l target/spotless-resolution.log
node scripts/audit-maven-plugins.mjs pom.xml target/resolved-artifacts.txt target/spotless-resolution.log
osv-scanner scan source -L pom.xml
```

### Style Guidelines

- **Google Java Style**: All code must conform to [Google Java Style Guide](https://google.github.io/styleguide/javaguide.html)
- **Line length**: Maximum 100 characters
- **Indentation**: 2 spaces (Google style)
- **Imports**: Organized and no wildcards

### Documentation

- All public classes and methods must have Javadoc
- Include `@param`, `@return`, and `@throws` tags as appropriate
- Write clear, concise descriptions

Example:

```java
/**
 * Adds two numbers together.
 *
 * @param a the first number
 * @param b the second number
 * @return the sum of a and b
 */
public static long add(long a, long b) {
  return a + b;
}
```

### Best Practices

- Keep methods focused and under 50 lines
- Keep classes under 500 lines
- Keep Java, `.mjs`, and `.js` files at or below 1000 lines (enforced by CI);
  the size check emits a warning from 900 lines
- Use meaningful variable and method names
- Avoid nested callbacks and complex control flow
- Prefer immutability where possible
- Use `final` for class fields when appropriate

## Testing Guidelines

### Test Organization

- Place tests in `src/test/java/` mirroring the source structure
- Name test classes with `Test` suffix: `MyPackageTest.java`
- Use descriptive test method names

### Test Structure

We use JUnit 6 with nested test classes for organization:

```java
@DisplayName("MyPackage")
class MyPackageTest {

  @Nested
  @DisplayName("add()")
  class AddTests {

    @Test
    @DisplayName("adds positive numbers correctly")
    void addsPositiveNumbers() {
      assertEquals(5, MyPackage.add(2, 3));
    }
  }
}
```

### Coverage Requirements

- Aim for 80%+ code coverage
- All public methods should have tests
- Include edge cases and error conditions

## Changesets

We use a changeset-based workflow (similar to JavaScript's `@changesets/cli`) to manage version bumps and changelogs. This approach:

- **Avoids merge conflicts** when multiple PRs are open
- **Associates changes with PRs** for better traceability
- **Determines version bump automatically** from changesets

### Creating a Changeset

For every PR that changes source code, add a changeset file:

```bash
# Using the script (recommended)
bun scripts/create-manual-changeset.mjs --bump-type patch --description "Fix a bug"
bun scripts/create-manual-changeset.mjs --bump-type minor --description "Add new feature"
bun scripts/create-manual-changeset.mjs --bump-type major --description "Breaking change"
```

Or create manually in `.changeset/`:

```markdown
---
'my-package': patch
---

Description of the changes made.
```

### Changeset Format

Each changeset has two parts:

1. **Frontmatter** (between `---` markers):
   - Package name and version bump type (major, minor, or patch)
2. **Description**:
   - Clear description of what changed
   - Use present tense ("Add feature" not "Added feature")
   - Reference issue numbers when applicable: "Fix login bug (#123)"

### Version Bump Types

- **patch**: Bug fixes, documentation updates, internal changes
- **minor**: New features, non-breaking enhancements
- **major**: Breaking changes, API changes

### Example Changeset

```markdown
---
'my-package': minor
---

Add async delay function with CompletableFuture support for non-blocking operations.
```

## Pull Request Process

### Before Submitting

1. Ensure all tests pass: `./mvnw verify`
2. Format your code: `./mvnw spotless:apply`
3. Create a changeset for source changes
4. Update documentation if needed

### PR Requirements

- Clear, descriptive title
- Description of changes
- Link to related issue (if applicable)
- All CI checks must pass
- At least one approval from maintainers

### PR Title Convention

Use conventional commit format:

- `feat: add new feature`
- `fix: resolve bug in X`
- `docs: update README`
- `refactor: improve code structure`
- `test: add tests for Y`
- `chore: update dependencies`

## Release Process

Releases are automated through GitHub Actions using the changeset workflow.

### How It Works

1. **PR Development**: Each PR includes a changeset describing the change
2. **PR Merge**: When PRs are merged to `main`, changesets accumulate
3. **Auto Release**: The release job detects pending changesets and:
   - Merges multiple changesets (highest bump type wins)
   - Bumps version according to changesets
   - Updates CHANGELOG.md
   - Creates a GitHub release
   - Uploads JAR artifacts
   - Downloads the published JARs and compares them byte-for-byte with the build

When no changesets remain, an automatic release or a manual changeset release
checks the GitHub release for the current POM version. If `gh release view`
reports `release not found` and that version's tag exists, it rebuilds from the
tag and creates the missing release without bumping or committing a version.
Authentication, network, and other lookup failures warn and skip recovery;
set `RELEASE_DEBUG=1` to show the lookup error in protected logs. Existing
releases are left alone. Recovery runs for the current version, so maintainers
must backfill older missing versions manually.

The provided release workflow distributes JARs through GitHub Releases; it does
not deploy to Maven Central. Projects that add Central publishing must configure
the publisher, credentials, signing, and required metadata, then verify that the
artifact is resolvable before creating the GitHub release.

### Release Modes (via workflow_dispatch)

|      Mode      |                  Description                  |
|----------------|-----------------------------------------------|
| `changeset`    | Release based on pending changesets (default) |
| `instant`      | Direct version bump without changesets        |
| `changeset-pr` | Create a PR with a new changeset              |

### Manual Release

Maintainers can trigger a release via GitHub Actions:

1. Go to Actions > CI/CD Pipeline
2. Click "Run workflow"
3. Select release mode and options

### Version Numbering

We follow [Semantic Versioning](https://semver.org/):

- **MAJOR**: Breaking changes
- **MINOR**: New features (backward compatible)
- **PATCH**: Bug fixes (backward compatible)

## Questions?

If you have questions, please:

1. Check existing issues
2. Open a new issue with your question
3. Tag it with the `question` label

Thank you for contributing!
