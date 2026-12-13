import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ProjectDetector,
  goModuleName,
  manifestName,
  parseGitHead,
  stripBuildDirs,
  tomlName,
} from '../../src/project.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'pw-projects-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function files(base: string, map: Record<string, string>): string {
  for (const [rel, content] of Object.entries(map)) {
    const p = join(base, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return base;
}

describe('manifest parsing', () => {
  it('reads names from TOML sections', () => {
    const py = '[build-system]\nname = "nope"\n\n[project]\nname = "orders-api"\nversion = "1"\n';
    expect(tomlName(py, ['project', 'tool.poetry'])).toBe('orders-api');
    expect(tomlName("[tool.poetry]\nname = 'poetry-app'\n", ['project', 'tool.poetry'])).toBe('poetry-app');
    expect(manifestName('Cargo.toml', '[package]\nname = "ferris" # comment\n')).toBe('ferris');
    expect(manifestName('Cargo.toml', '[workspace]\nmembers = ["a"]\n')).toBeUndefined();
  });

  it('reads go module names, dropping major-version suffixes', () => {
    expect(goModuleName('module github.com/acme/billing\n\ngo 1.23\n')).toBe('billing');
    expect(goModuleName('module example.com/acme/api/v2\n')).toBe('api');
    expect(goModuleName('go 1.22\n')).toBeUndefined();
  });

  it('reads JSON manifests, including JSONC and composer vendor names', () => {
    expect(manifestName('package.json', '{"name": "@acme/web"}')).toBe('@acme/web');
    expect(manifestName('package.json', '{"private": true}')).toBeUndefined();
    expect(manifestName('deno.jsonc', '// hi\n{ "name": "deno-app" }')).toBe('deno-app');
    expect(manifestName('composer.json', '{"name": "acme/shop"}')).toBe('shop');
    expect(manifestName('Gemfile', 'source "https://rubygems.org"')).toBeUndefined();
  });

  it('parses git HEAD', () => {
    expect(parseGitHead('ref: refs/heads/main\n')).toBe('main');
    expect(parseGitHead('ref: refs/heads/feature/login-page\n')).toBe('feature/login-page');
    expect(parseGitHead('3f9c1b7e3d5a6c8b9d0e1f2a3b4c5d6e7f8a9b0c\n')).toBe('detached 3f9c1b7');
    expect(parseGitHead('garbage')).toBeUndefined();
  });

  it('cuts paths at dependency and build folders', () => {
    expect(stripBuildDirs('/home/dev/shop/node_modules/.bin')).toBe('/home/dev/shop');
    expect(stripBuildDirs('/home/dev/app/.next/standalone/apps/web')).toBe('/home/dev/app');
    expect(stripBuildDirs('/home/dev/api/.venv/bin')).toBe('/home/dev/api');
    expect(stripBuildDirs('/home/dev/build/app')).toBe('/home/dev/build/app');
    expect(stripBuildDirs('C:\\Users\\dev\\shop\\node_modules\\.bin')).toBe('C:\\Users\\dev\\shop');
    expect(stripBuildDirs('/home/dev/my.next-app/src')).toBe('/home/dev/my.next-app/src');
  });
});

describe('ProjectDetector', () => {
  const home = files(join(root, 'home'), { 'package.json': '{"name":"stray-home-package"}' });
  const detector = new ProjectDetector(home);

  it('finds the nearest package.json and the git branch', async () => {
    const shop = files(join(home, 'code/shop-frontend'), {
      'package.json': '{"name":"shop-frontend"}',
      '.git/HEAD': 'ref: refs/heads/main\n',
      'src/pages/index.tsx': '',
    });
    const p = await detector.detect(join(shop, 'src/pages'));
    expect(p).toEqual({
      root: shop,
      name: 'shop-frontend',
      kind: 'node',
      manifest: 'package.json',
      gitRoot: shop,
      branch: 'main',
    });
    expect(await detector.detect(join(shop, 'node_modules/.bin'))).toMatchObject({ name: 'shop-frontend' });
  });

  it('names monorepo packages with their workspace', async () => {
    const mono = files(join(home, 'code/acme'), {
      'package.json': '{"name":"acme-monorepo","private":true}',
      '.git/HEAD': 'ref: refs/heads/feature/checkout\n',
      'apps/web/package.json': '{"name":"@acme/web"}',
    });
    const p = await detector.detect(join(mono, 'apps/web'));
    expect(p).toMatchObject({
      root: join(mono, 'apps/web'),
      name: '@acme/web',
      workspace: 'acme-monorepo',
      branch: 'feature/checkout',
      gitRoot: mono,
    });
  });

  it('follows .git files used by worktrees', async () => {
    const gitdir = files(join(root, 'gitdirs/wt'), { HEAD: 'ref: refs/heads/hotfix\n' });
    const wt = files(join(home, 'code/shop-hotfix'), {
      'pyproject.toml': '[project]\nname = "shop-api"\n',
      '.git': `gitdir: ${gitdir}\n`,
    });
    expect(await detector.detect(wt)).toMatchObject({ name: 'shop-api', kind: 'python', branch: 'hotfix' });
  });

  it('supports Rust, Go and plain git folders', async () => {
    const rust = files(join(home, 'code/ferris'), { 'Cargo.toml': '[package]\nname = "ferris-api"\n' });
    const go = files(join(home, 'code/billing'), { 'go.mod': 'module github.com/acme/billing/v3\n' });
    const plain = files(join(home, 'code/scratch'), { '.git/HEAD': 'ref: refs/heads/main\n', 'x/y.txt': '' });
    expect(await detector.detect(rust)).toMatchObject({ name: 'ferris-api', kind: 'rust' });
    expect(await detector.detect(go)).toMatchObject({ name: 'billing', kind: 'go' });
    expect(await detector.detect(join(plain, 'x'))).toMatchObject({
      name: 'scratch',
      kind: 'git',
      branch: 'main',
    });
  });

  it('uses the folder name when the manifest has no name', async () => {
    const rb = files(join(home, 'code/storefront'), { Gemfile: 'source "https://rubygems.org"\n' });
    expect(await detector.detect(rb)).toMatchObject({ name: 'storefront', kind: 'ruby' });
  });

  it('never treats the home folder or the filesystem root as a project', async () => {
    files(home, { 'Downloads/a.txt': '' });
    expect(await detector.detect(join(home, 'Downloads'))).toBeNull();
    expect(await detector.detect(home)).toBeNull();
    expect(await detector.detect('/')).toBeNull();
    expect(await detector.detect(undefined)).toBeNull();
    expect(await detector.detect('relative/path')).toBeNull();
  });
});
