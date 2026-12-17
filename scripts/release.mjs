#!/usr/bin/env node
/**
 * Release helpers. No dependencies; run with Node 22 or newer.
 *
 *   node scripts/release.mjs ready
 *     Run before `npm version` changes anything: the "## [Unreleased]"
 *     section of CHANGELOG.md must list what changed.
 *
 *   node scripts/release.mjs changelog [version]
 *     Run by `npm version` (the "version" script): moves the notes under
 *     "## [Unreleased]" to a new "## [version] - date" section.
 *
 *   node scripts/release.mjs check <tag> <notes-file>
 *     Run by the Release workflow: the tag must name the version in
 *     package.json and CHANGELOG.md must have notes for it. Writes the notes
 *     to <notes-file> and, on GitHub Actions, the version and npm dist-tag to
 *     the step outputs.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/**
 * The version a release tag names: "v1.2.3" gives "1.2.3".
 * @param {string | undefined} tag
 * @returns {string}
 */
export function versionFromTag(tag) {
  const version = /^v(.+)$/.exec(tag ?? '')?.[1];
  if (!version || !SEMVER.test(version)) {
    throw new Error(`"${tag ?? ''}" is not a release tag. Release tags look like v1.2.3 or v1.2.3-beta.1.`);
  }
  return version;
}

/**
 * Pre-releases go to the "next" dist-tag so that `npx portwrangler` keeps getting the latest stable version.
 * @param {string} version
 */
export function distTag(version) {
  return version.includes('-') ? 'next' : 'latest';
}

/** @param {string} s */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @param {string} version */
const headingFor = (version) => new RegExp(`^## \\[?v?${escapeRe(version)}\\]?(?:\\s|$)`);

const UNRELEASED = /^## \[?Unreleased\]?\s*$/i;

/**
 * Where the section that starts at `start` ends: the next "## " heading, the
 * link definitions at the end of the file, or the end of the file.
 * @param {string[]} lines
 * @param {number} start
 */
function sectionEnd(lines, start) {
  const end = lines.findIndex((l, i) => i > start && (/^## /.test(l) || /^\[[^\]]+\]:\s/.test(l)));
  return end === -1 ? lines.length : end;
}

/**
 * The section whose heading matches `heading`, with its trimmed text.
 * @param {string[]} lines
 * @param {RegExp} heading
 */
function section(lines, heading) {
  const start = lines.findIndex((l) => heading.test(l));
  if (start === -1) return null;
  const end = sectionEnd(lines, start);
  const notes = lines
    .slice(start + 1, end)
    .join('\n')
    .trim();
  return { start, end, notes };
}

/**
 * The notes under "## [version]" in a Keep a Changelog file, without the heading.
 * @param {string} changelog
 * @param {string} version
 */
export function releaseNotes(changelog, version) {
  const found = section(changelog.split(/\r?\n/), headingFor(version));
  if (!found) throw new Error(`CHANGELOG.md has no "## [${version}]" section.`);
  if (!found.notes) throw new Error(`The "## [${version}]" section of CHANGELOG.md is empty.`);
  return found.notes;
}

/**
 * The notes under "## [Unreleased]". Throws when the section is missing or empty.
 * @param {string} changelog
 */
export function unreleasedNotes(changelog) {
  const found = section(changelog.split(/\r?\n/), UNRELEASED);
  if (!found) throw new Error('CHANGELOG.md has no "## [Unreleased]" section.');
  if (!found.notes) {
    throw new Error('The "## [Unreleased]" section of CHANGELOG.md is empty. List what changed first.');
  }
  return found.notes;
}

/**
 * Moves the notes under "## [Unreleased]" to a new "## [version] - date"
 * section and leaves an empty "## [Unreleased]" above it.
 * @param {string} changelog
 * @param {string} version
 * @param {string} date YYYY-MM-DD
 */
export function addRelease(changelog, version, date) {
  if (!SEMVER.test(version)) throw new Error(`"${version}" is not a version like 1.2.3.`);
  const lines = changelog.split(/\r?\n/);
  if (lines.some((l) => headingFor(version).test(l))) {
    throw new Error(`CHANGELOG.md already has a section for ${version}.`);
  }
  unreleasedNotes(changelog);
  const found = section(lines, UNRELEASED);
  if (!found) throw new Error('CHANGELOG.md has no "## [Unreleased]" section.');
  const rest = lines.slice(found.end);
  return [
    ...lines.slice(0, found.start + 1),
    '',
    `## [${version}] - ${date}`,
    '',
    found.notes,
    ...(rest.length ? ['', ...rest] : ['']),
  ].join('\n');
}

/** @param {string[]} args */
function main(args) {
  const [command, ...rest] = args;
  const root = new URL('../', import.meta.url);
  const changelogFile = new URL('CHANGELOG.md', root);
  /** @type {{ version: string }} */
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

  if (command === 'ready') {
    unreleasedNotes(readFileSync(changelogFile, 'utf8'));
    console.log('CHANGELOG.md: the Unreleased section lists the changes.');
    return;
  }

  if (command === 'changelog') {
    // While its "version" script runs, `npm version` puts the new version in npm_package_version.
    const version = rest[0] ?? process.env.npm_package_version ?? pkg.version;
    const date = new Date().toISOString().slice(0, 10);
    writeFileSync(changelogFile, addRelease(readFileSync(changelogFile, 'utf8'), version, date));
    console.log(`CHANGELOG.md: the Unreleased notes are now under ${version} (${date}).`);
    return;
  }

  if (command === 'check') {
    const [tag, notesFile] = rest;
    if (!notesFile) throw new Error('Usage: node scripts/release.mjs check <tag> <notes-file>');
    const version = versionFromTag(tag);
    if (version !== pkg.version) {
      throw new Error(
        `The tag ${tag} does not match the version in package.json (${pkg.version}). Tag the commit that "npm version" made.`,
      );
    }
    writeFileSync(notesFile, `${releaseNotes(readFileSync(changelogFile, 'utf8'), version)}\n`);
    const tagName = distTag(version);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\ndist_tag=${tagName}\n`);
    }
    console.log(
      `Release ${version}: the tag, package.json and CHANGELOG.md agree. npm dist-tag: ${tagName}.`,
    );
    return;
  }

  throw new Error('Usage: node scripts/release.mjs ready | changelog [version] | check <tag> <notes-file>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(process.env.GITHUB_ACTIONS ? `::error::${message}` : `release: ${message}`);
    process.exitCode = 1;
  }
}
