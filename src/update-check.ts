import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSettings } from './settings.js';
import { stateDir } from './state.js';

/**
 * The only address PortWrangler ever contacts, and only after the user runs
 * `portwrangler config update-check on`. It sends nothing about the machine:
 * a plain GET for the latest published version.
 */
export const REGISTRY_URL = 'https://registry.npmjs.org/portwrangler/latest';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface UpdateCache {
  checkedAt: number;
  latest: string;
}

export interface UpdateCheckDeps {
  /** Whether the user turned the check on (default: read from settings). */
  enabled?: boolean;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  readCache?: () => UpdateCache | null;
  writeCache?: (cache: UpdateCache) => void;
}

const cachePath = () => join(stateDir(), 'update-check.json');

export function readUpdateCache(): UpdateCache | null {
  try {
    const c = JSON.parse(readFileSync(cachePath(), 'utf8')) as Partial<UpdateCache>;
    return typeof c.checkedAt === 'number' && typeof c.latest === 'string'
      ? { checkedAt: c.checkedAt, latest: c.latest }
      : null;
  } catch {
    return null;
  }
}

function writeUpdateCache(cache: UpdateCache): void {
  try {
    mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
    writeFileSync(cachePath(), `${JSON.stringify(cache)}\n`, { mode: 0o600 });
  } catch {
    /* a cache that cannot be written only means asking again next time */
  }
}

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?$/;

/** True when version `a` is newer than `b`. A pre-release never counts as newer. */
export function isNewer(a: string, b: string): boolean {
  const x = VERSION_RE.exec(a);
  const y = VERSION_RE.exec(b);
  if (!x || !y || x[4]) return false;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d > 0;
  }
  // Same numbers: a release is newer than its own pre-release.
  return !!y[4];
}

/**
 * The newer version on npm, or null. With the check off (the default) it
 * returns at once and touches no network. With it on, it asks npm at most once
 * a day, gives up after 2 seconds, and never fails loudly.
 */
export async function newerVersion(current: string, deps: UpdateCheckDeps = {}): Promise<string | null> {
  if (!(deps.enabled ?? readSettings().updateCheck)) return null;
  const now = (deps.now ?? Date.now)();
  const cached = (deps.readCache ?? readUpdateCache)();
  let latest = cached && now - cached.checkedAt < DAY_MS ? cached.latest : null;
  if (latest === null) {
    try {
      const res = await (deps.fetch ?? fetch)(REGISTRY_URL, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { version?: unknown };
      if (typeof body.version !== 'string' || !VERSION_RE.test(body.version)) return null;
      latest = body.version;
      (deps.writeCache ?? writeUpdateCache)({ checkedAt: now, latest });
    } catch {
      return null;
    }
  }
  return isNewer(latest, current) ? latest : null;
}
