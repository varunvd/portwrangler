import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addManaged,
  findManaged,
  logFileFor,
  readRegistry,
  stateDir,
  type ManagedEntry,
} from '../../src/state.js';

const home = mkdtempSync(join(tmpdir(), 'pw-state-'));
const before = process.env.PORTWRANGLER_HOME;
beforeAll(() => {
  process.env.PORTWRANGLER_HOME = home;
});
afterAll(() => {
  if (before === undefined) delete process.env.PORTWRANGLER_HOME;
  else process.env.PORTWRANGLER_HOME = before;
  rmSync(home, { recursive: true, force: true });
});

const entry = (pid: number, startedAt = `s${pid}`): ManagedEntry => ({
  pid,
  startedAt,
  argv: ['npm', 'run', 'dev'],
  cwd: '/p',
  logFile: '/p.log',
  name: 'p',
  createdAt: 1,
});

describe('registry of processes PortWrangler started', () => {
  it('lives in PORTWRANGLER_HOME when set', () => {
    expect(stateDir()).toBe(home);
  });

  it('adds entries, drops exited ones and matches on pid and start time', () => {
    addManaged(entry(1), () => true);
    addManaged(entry(2), () => true);
    expect(readRegistry().map((e) => e.pid)).toEqual([1, 2]);
    addManaged(entry(3), (e) => e.pid !== 1);
    expect(readRegistry().map((e) => e.pid)).toEqual([2, 3]);
    expect(findManaged(2, 's2')?.argv).toEqual(['npm', 'run', 'dev']);
    expect(findManaged(2, 'a later process with the same pid')).toBeUndefined();
    expect(findManaged(2, undefined)).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('is private to the user and stores no environment', () => {
    const file = join(home, 'managed.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).not.toMatch(/env/i);
  });

  it('survives a damaged file', () => {
    writeFileSync(join(home, 'managed.json'), '{not json');
    expect(readRegistry()).toEqual([]);
  });
});

describe('log files', () => {
  it('get safe names inside the logs folder', () => {
    const f = logFileFor('../../etc/passwd shop:3000');
    expect(f).toBe(join(home, 'logs', 'etc-passwd-shop-3000.log'));
    expect(logFileFor('***')).toBe(join(home, 'logs', 'process.log'));
  });

  it('rotate when they grow past 10 MB', () => {
    const f = logFileFor('big');
    writeFileSync(f, Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(logFileFor('big')).toBe(f);
    expect(statSync(`${f}.1`).size).toBe(10 * 1024 * 1024 + 1);
  });
});
