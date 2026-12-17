#!/usr/bin/env node
/**
 * Checks what `npm publish` would upload, after `npm run build`:
 * only the launcher, the bundle and the docs; no runtime dependencies (so
 * `npx portwrangler` installs one package); and nothing that runs at install time.
 *
 *   node scripts/check-package.mjs            (CI)
 *   node scripts/check-package.mjs --release  (also needs README.md and CHANGELOG.md)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The only files the package may contain. */
export const ALLOWED = [
  /^package\.json$/,
  /^README\.md$/,
  /^LICENSE$/,
  /^CHANGELOG\.md$/,
  /^bin\/portwrangler\.js$/,
  /^dist\/[\w.-]+\.js$/,
];
export const REQUIRED = ['package.json', 'LICENSE', 'bin/portwrangler.js', 'dist/main.js'];
export const REQUIRED_FOR_RELEASE = ['README.md', 'CHANGELOG.md'];
/** About twice today's size (1.2 MB): a jump past it usually means something was bundled by mistake. */
export const MAX_UNPACKED_BYTES = 2.5 * 1024 * 1024;

const DEPENDENCY_KEYS = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'bundleDependencies',
  'bundledDependencies',
];
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall'];

/**
 * @typedef {{ files: { path: string }[], unpackedSize: number, size: number, name: string, version: string }} PackInfo
 * @typedef {{ bin?: Record<string, string> | string, scripts?: Record<string, string>, [key: string]: unknown }} PackageJson
 */

/** @param {number} n */
const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;

/**
 * Everything wrong with the package, as sentences. Empty when it is fine.
 * @param {PackInfo} pack what `npm pack --dry-run --json` reports
 * @param {PackageJson} pkg package.json
 * @param {{ release?: boolean }} [opts]
 */
export function packageProblems(pack, pkg, opts = {}) {
  /** @type {string[]} */
  const problems = [];
  const files = pack.files.map((f) => f.path);
  for (const file of files) {
    if (!ALLOWED.some((re) => re.test(file))) problems.push(`${file} should not be in the package.`);
  }
  for (const file of [...REQUIRED, ...(opts.release ? REQUIRED_FOR_RELEASE : [])]) {
    if (!files.includes(file)) problems.push(`${file} is missing from the package.`);
  }
  for (const key of DEPENDENCY_KEYS) {
    const value = pkg[key];
    const count = Array.isArray(value)
      ? value.length
      : value && typeof value === 'object'
        ? Object.keys(value).length
        : value
          ? 1
          : 0;
    if (count) problems.push(`package.json has ${key}. Everything has to be bundled into dist instead.`);
  }
  for (const script of INSTALL_SCRIPTS) {
    if (pkg.scripts?.[script]) {
      problems.push(
        `package.json has a "${script}" script. Nothing may run when someone installs PortWrangler.`,
      );
    }
  }
  const bin = typeof pkg.bin === 'object' ? pkg.bin.portwrangler : undefined;
  if (bin !== 'bin/portwrangler.js')
    problems.push('package.json must point bin.portwrangler at bin/portwrangler.js.');
  if (pack.unpackedSize > MAX_UNPACKED_BYTES) {
    problems.push(
      `The package unpacks to ${mb(pack.unpackedSize)}, over the ${mb(MAX_UNPACKED_BYTES)} limit.`,
    );
  }
  return problems;
}

function main() {
  const release = process.argv.includes('--release');
  const root = new URL('../', import.meta.url);
  /** @type {PackageJson} */
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  // --ignore-scripts: check the build that is already there, exactly as it will be uploaded.
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts', '--silent'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  /** @type {PackInfo[]} */
  const [pack] = JSON.parse(out);
  if (!pack) throw new Error('npm pack printed nothing.');
  const problems = packageProblems(pack, pkg, { release });
  for (const p of problems) console.error(process.env.GITHUB_ACTIONS ? `::error::${p}` : `✗ ${p}`);
  if (problems.length) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `${pack.name}@${pack.version}: ${pack.files.length} files, ${mb(pack.unpackedSize)} unpacked, ${mb(pack.size)} to download.`,
  );
  console.log('No dependencies, no install scripts, only bin/, dist/ and the docs.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(`check-package: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
