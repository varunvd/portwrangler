import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { packageProblems } from '../../scripts/check-package.mjs';
import {
  addRelease,
  distTag,
  releaseNotes,
  unreleasedNotes,
  versionFromTag,
} from '../../scripts/release.mjs';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

describe('release tags', () => {
  it('accept v1.2.3 and pre-releases, and nothing else', () => {
    expect(versionFromTag('v0.1.0')).toBe('0.1.0');
    expect(versionFromTag('v1.2.3-beta.1')).toBe('1.2.3-beta.1');
    for (const bad of ['0.1.0', 'v1.2', 'v01.2.3', 'v1.2.3.4', 'release-1', 'v1.2.3+build', '', undefined]) {
      expect(() => versionFromTag(bad)).toThrow(/not a release tag/);
    }
  });

  it('publish pre-releases under "next", so npx keeps getting the stable version', () => {
    expect(distTag('1.2.3')).toBe('latest');
    expect(distTag('1.3.0-beta.0')).toBe('next');
  });
});

const CHANGELOG = `# Changelog

## [Unreleased]

### Added

- A thing.

## [0.1.0] - 2026-12-01

### Added

- The first version.
`;

describe('CHANGELOG.md', () => {
  it('gives the notes of one version', () => {
    expect(releaseNotes(CHANGELOG, '0.1.0')).toBe('### Added\n\n- The first version.');
    expect(() => releaseNotes(CHANGELOG, '0.2.0')).toThrow(/no "## \[0\.2\.0\]" section/);
    expect(() => releaseNotes('## [0.2.0] - 2026-12-17\n\n## [0.1.0]\n- x\n', '0.2.0')).toThrow(/empty/);
  });

  it('moves the Unreleased notes under the new version and keeps an empty Unreleased section', () => {
    const next = addRelease(CHANGELOG, '0.2.0', '2026-12-17');
    expect(next).toBe(
      CHANGELOG.replace(
        '## [Unreleased]\n\n### Added',
        '## [Unreleased]\n\n## [0.2.0] - 2026-12-17\n\n### Added',
      ),
    );
    expect(releaseNotes(next, '0.2.0')).toBe('### Added\n\n- A thing.');
    expect(releaseNotes(next, '0.1.0')).toBe('### Added\n\n- The first version.');
    expect(() => unreleasedNotes(next)).toThrow(/is empty/);
  });

  it('refuses a release with nothing listed, a version twice, or a bad version', () => {
    const empty = addRelease(CHANGELOG, '0.2.0', '2026-12-17');
    expect(() => addRelease(empty, '0.3.0', '2026-12-18')).toThrow(/is empty/);
    expect(() => addRelease(CHANGELOG, '0.1.0', '2026-12-17')).toThrow(/already has a section/);
    expect(() => addRelease(CHANGELOG, 'next', '2026-12-17')).toThrow(/not a version/);
    expect(() => addRelease('# Changelog\n', '0.2.0', '2026-12-17')).toThrow(/no "## \[Unreleased\]"/);
  });

  it('is ready for the first release', () => {
    const real = read('CHANGELOG.md');
    expect(unreleasedNotes(real)).toContain('npx portwrangler');
    const released = addRelease(real, '0.1.0', '2026-12-17');
    expect(releaseNotes(released, '0.1.0')).toBe(unreleasedNotes(real));
    expect(released.endsWith('\n')).toBe(true);
  });
});

describe('the npm package', () => {
  const pack = (paths: string[], unpackedSize = 1_250_000) => ({
    name: 'portwrangler',
    version: '0.1.0',
    size: 280_000,
    unpackedSize,
    files: paths.map((path) => ({ path })),
  });
  const files = [
    'package.json',
    'README.md',
    'LICENSE',
    'CHANGELOG.md',
    'bin/portwrangler.js',
    'dist/main.js',
    'dist/App-TWLRA2UC.js',
  ];
  const pkg = { bin: { portwrangler: 'bin/portwrangler.js' }, scripts: { build: 'tsup' } };

  it('holds only the launcher, the bundle and the docs', () => {
    expect(packageProblems(pack(files), pkg, { release: true })).toEqual([]);
    expect(
      packageProblems(pack([...files, 'src/cli.ts', 'dist/main.js.map', '.env', 'test/x.test.ts']), pkg),
    ).toEqual([
      'src/cli.ts should not be in the package.',
      'dist/main.js.map should not be in the package.',
      '.env should not be in the package.',
      'test/x.test.ts should not be in the package.',
    ]);
  });

  it('needs the README and the changelog for a release', () => {
    const withoutDocs = files.filter((f) => !['README.md', 'CHANGELOG.md'].includes(f));
    expect(packageProblems(pack(withoutDocs), pkg)).toEqual([]);
    expect(packageProblems(pack(withoutDocs), pkg, { release: true })).toEqual([
      'README.md is missing from the package.',
      'CHANGELOG.md is missing from the package.',
    ]);
    expect(packageProblems(pack(['package.json']), pkg)).toHaveLength(3);
  });

  it('has no dependencies, runs nothing at install time, and stays small', () => {
    const bad = {
      bin: 'cli.js',
      dependencies: { ink: '^8' },
      bundleDependencies: true,
      scripts: { postinstall: 'node x.js', preinstall: 'curl …' },
    };
    expect(packageProblems(pack(files, 9_000_000), bad)).toEqual([
      'package.json has dependencies. Everything has to be bundled into dist instead.',
      'package.json has bundleDependencies. Everything has to be bundled into dist instead.',
      'package.json has a "preinstall" script. Nothing may run when someone installs PortWrangler.',
      'package.json has a "postinstall" script. Nothing may run when someone installs PortWrangler.',
      'package.json must point bin.portwrangler at bin/portwrangler.js.',
      'The package unpacks to 8.58 MB, over the 2.50 MB limit.',
    ]);
  });

  it('is set up that way in package.json', () => {
    const real = JSON.parse(read('package.json'));
    expect(packageProblems(pack(files), real)).toEqual([]);
    expect(real.files).toEqual(['bin', 'dist', 'README.md', 'LICENSE', 'CHANGELOG.md']);
    expect(real.repository.url).toBe('git+https://github.com/varunvd/portwrangler.git');
  });
});

describe('the release workflow', () => {
  const release = read('.github/workflows/release.yml');
  const ci = read('.github/workflows/ci.yml');

  it('runs only for version tags, never for branches, pull requests or by hand', () => {
    const on = release.slice(release.indexOf('\non:'), release.indexOf('\npermissions:'));
    expect(on).toContain("tags: ['v*.*.*']");
    expect(on).not.toMatch(/branches|pull_request|workflow_dispatch|schedule/);
  });

  it('publishes only after all of CI passes on the tagged commit', () => {
    expect(ci).toMatch(/^ {2}workflow_call:/m);
    expect(release).toContain('uses: ./.github/workflows/ci.yml');
    expect(release).toMatch(/publish:[\s\S]*?needs: ci\n/);
    expect(release).toMatch(/github-release:[\s\S]*?needs: publish\n/);
  });

  it('gives each job only the access it needs', () => {
    expect(release).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(release.match(/id-token: write/g)).toHaveLength(1);
    expect(release.match(/contents: write/g)).toHaveLength(1);
    expect(release).toMatch(/publish:[\s\S]*?id-token: write[\s\S]*?github-release:[\s\S]*?contents: write/);
  });

  it('uses the npm token only as the publish step’s NODE_AUTH_TOKEN', () => {
    expect(release.match(/secrets\./g)).toHaveLength(1);
    expect(release).toContain('NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}');
  });

  it('publishes exactly the checked build, with provenance', () => {
    expect(release).toContain('node scripts/check-package.mjs --release');
    for (const cmd of release.match(/npm (?:stage )?publish [^\n]*/g) ?? []) {
      expect(cmd).toContain('--provenance');
      expect(cmd).toContain('--ignore-scripts');
    }
    expect(release.match(/npm (?:stage )?publish --/g)).toHaveLength(2);
  });
});
