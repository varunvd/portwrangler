# Releasing PortWrangler

Releases go to npm from GitHub Actions when a version tag such as `v1.2.3` is pushed.
Nothing is ever published from a branch or a pull request.

Versions follow [Semantic Versioning](https://semver.org/). Before 1.0, a new minor version
(0.2.0) may change behaviour, and a patch version (0.1.1) only fixes things. Pre-releases such
as `1.1.0-beta.0` are published under the npm dist-tag `next`, so `npx portwrangler` keeps
getting the latest stable version.

## What the Release workflow does

[`.github/workflows/release.yml`](.github/workflows/release.yml), on a `v*.*.*` tag:

1. Runs all of CI again on the tagged commit: lint, type-check, tests on Linux
   (Node 22, 24 and 26) and macOS (Node 22 and 26), the Windows basics, the secret scan, and installing the packed
   package the way a user would.
2. Checks that the tag matches `package.json`, `CHANGELOG.md` has notes for the version, the
   commit is on `main`, and the version is not on npm yet (npm never lets a version be reused).
3. Builds, and checks the package holds only `bin/`, `dist/` and the docs, with no
   dependencies and no install scripts.
4. Publishes with [provenance](https://docs.npmjs.com/generating-provenance-statements), so
   npm shows which commit and workflow built it. Or it stages the release instead (see below).
5. Creates the GitHub release with the notes from `CHANGELOG.md`.
6. Installs the published version with `npx` on fresh macOS and Linux machines and runs it,
   to prove that `npx portwrangler` works for a new user.

## One-time setup

npm now prefers [trusted publishing](https://docs.npmjs.com/trusted-publishers): GitHub
Actions proves to npm which repository and workflow it is, so no npm token is stored
anywhere. npm can only set this up for a package that already exists, so the very first
version is published another way. npm also plans to stop direct publishing with access
tokens on 28 February 2027.

### 1. The first version

Choose one:

- **From your own machine (simplest).** With Node 22.14 or newer, in a clean checkout of the
  tagged release commit, run `npm ci`, `npm login` and `npm publish`. Publishing builds the
  package first, and npm asks for your two-factor code. This one version has no provenance.
- **From the workflow, with a temporary token.** Only until 28 February 2027. On npmjs.com,
  create a granular access token with read and write access, "Bypass two-factor
  authentication" ticked and a short expiry. Save it as the repository secret `NPM_TOKEN`
  (Settings → Secrets and variables → Actions), then push the release tag. Afterwards, delete
  the token on npmjs.com and the secret on GitHub.

### 2. Trusted publishing

On npmjs.com, open the package's **Settings**, find **Trusted Publisher** and choose GitHub
Actions:

| Field                | Value                                              |
| -------------------- | -------------------------------------------------- |
| Organization or user | `varunvd`                                          |
| Repository           | `portwrangler`                                     |
| Workflow filename    | `release.yml`                                      |
| Environment name     | `npm`                                              |
| Allowed actions      | tick `npm publish`, or see "Staged releases" below |

npm does not check these fields when you save them; a mistake shows up at the next release.
Then, under **Publishing access**, choose "Require two-factor authentication and disallow
tokens", and delete the `NPM_TOKEN` secret if you created one.

### 3. Optional: approve each release in GitHub

Settings → Environments → `npm` → Required reviewers → add yourself. The publish job then
waits for your approval in the Actions tab. (The environment appears after the first release
run; you can also create it there yourself.)

## Staged releases

New trusted publisher setups only allow staged releases until you tick `npm publish`. To
keep it that way and approve every version with your two-factor code, set the repository
variable `NPM_PUBLISH_MODE` to `stage` (Settings → Secrets and variables → Actions →
Variables). The workflow then runs `npm stage publish`: the version is uploaded but stays
private until you approve it on npmjs.com (the package's Staged Packages tab) or with
`npm stage approve`. The GitHub release is created as a draft; publish it after approving.
See npm's [staged publishing](https://docs.npmjs.com/staged-publishing) page.

## Making a release

1. Under `## [Unreleased]` in `CHANGELOG.md`, list what changed (Added, Changed, Fixed).
   Commit it.
2. Run `npm version patch` (or `minor`, `major`, or an exact version). It:
   - checks the Unreleased section is not empty, then runs lint, type-check and the tests;
   - moves the Unreleased notes under the new version with today's date;
   - commits "Release vX.Y.Z" and tags `vX.Y.Z`.

   For the first release, `package.json` already says 0.1.0: run
   `npm version 0.1.0 --allow-same-version`.

3. Push the commit and the tag: `git push origin main vX.Y.Z`.
4. Watch the Release workflow in the Actions tab.

## When something goes wrong

- **A check or test fails before publishing.** Nothing was published. Delete the tag
  (`git push origin :refs/tags/vX.Y.Z` and `git tag -d vX.Y.Z`), fix the problem on `main`,
  tag the fixed commit again (`git tag -a vX.Y.Z -m "Release vX.Y.Z"`) and push the tag.
- **npm says the version already exists.** Versions can never be reused on npm. Release the
  next patch version.
- **npm refuses the publish** (ENEEDAUTH, 403 or 404). For the first version, see step 1
  above. Later, check the trusted publisher fields, and that `npm publish` is allowed or
  `NPM_PUBLISH_MODE` is `stage`. The run's summary lists the usual causes.
- **npm published it but the GitHub release failed.** Re-run the failed job.
