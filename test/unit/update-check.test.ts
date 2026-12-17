import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSettings, writeSettings } from '../../src/settings.js';
import { REGISTRY_URL, isNewer, newerVersion, type UpdateCache } from '../../src/update-check.js';

let home: string;
const saved = process.env.PORTWRANGLER_HOME;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'pw-settings-'));
  process.env.PORTWRANGLER_HOME = home;
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
  if (saved === undefined) delete process.env.PORTWRANGLER_HOME;
  else process.env.PORTWRANGLER_HOME = saved;
});

const reply = (body: unknown, status = 200) =>
  vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));

describe('the update check', () => {
  it('is off unless the user turns it on, and then makes no network call at all', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    expect(readSettings()).toEqual({ updateCheck: false });
    expect(await newerVersion('0.1.0')).toBeNull();
    writeSettings({ updateCheck: false });
    expect(await newerVersion('0.1.0')).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('when on, asks the npm registry for the latest version only', async () => {
    writeSettings({ updateCheck: true });
    expect(readSettings().updateCheck).toBe(true);
    const fetch = reply({ version: '0.2.0', name: 'portwrangler' });
    let cache: UpdateCache | null = null;
    const deps = {
      fetch,
      now: () => 1_000,
      readCache: () => cache,
      writeCache: (c: UpdateCache) => (cache = c),
    };
    expect(await newerVersion('0.1.0', deps)).toBe('0.2.0');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(REGISTRY_URL);
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.body).toBeUndefined();
    expect(cache).toEqual({ checkedAt: 1_000, latest: '0.2.0' });
  });

  it('asks at most once a day', async () => {
    const fetch = reply({ version: '0.3.0' });
    const day = 24 * 60 * 60 * 1000;
    const fresh = { checkedAt: 0, latest: '0.2.0' };
    const deps = { enabled: true, fetch, readCache: () => fresh, writeCache: () => {} };
    expect(await newerVersion('0.1.0', { ...deps, now: () => day - 1 })).toBe('0.2.0');
    expect(fetch).not.toHaveBeenCalled();
    expect(await newerVersion('0.1.0', { ...deps, now: () => day + 1 })).toBe('0.3.0');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when offline, slow or answered with nonsense', async () => {
    const base = { enabled: true, readCache: () => null, writeCache: () => {} };
    const failing = vi.fn(async () => {
      throw new Error('offline');
    });
    expect(await newerVersion('0.1.0', { ...base, fetch: failing })).toBeNull();
    expect(await newerVersion('0.1.0', { ...base, fetch: reply({}, 500) })).toBeNull();
    expect(await newerVersion('0.1.0', { ...base, fetch: reply({ version: '<script>' }) })).toBeNull();
    expect(await newerVersion('0.1.0', { ...base, fetch: reply({ version: '0.1.0' }) })).toBeNull();
  });

  it('compares versions', () => {
    expect(isNewer('0.2.0', '0.1.9')).toBe(true);
    expect(isNewer('1.0.0', '0.9.9')).toBe(true);
    expect(isNewer('0.1.10', '0.1.9')).toBe(true);
    expect(isNewer('0.1.0', '0.1.0')).toBe(false);
    expect(isNewer('0.1.0', '0.2.0')).toBe(false);
    expect(isNewer('0.2.0-beta.1', '0.1.0')).toBe(false);
    expect(isNewer('0.2.0', '0.2.0-beta.1')).toBe(true);
    expect(isNewer('nonsense', '0.1.0')).toBe(false);
  });
});
