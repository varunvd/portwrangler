/**
 * The commands never stop anything without a confirmation or --yes, and never
 * touch read-only or supervised services. The machine is fake and executeStop
 * is a spy, so nothing real can be stopped by these tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { machine } from '../helpers/fakes.js';

const fake = machine();

vi.mock('../../src/ui/actions.js', async (orig) => ({
  ...(await orig<typeof import('../../src/ui/actions.js')>()),
  loadView: vi.fn(async () => fake.view),
}));
vi.mock('../../src/actions/stop.js', async (orig) => ({
  ...(await orig<typeof import('../../src/actions/stop.js')>()),
  executeStop: vi.fn(async () => ({ status: 'stopped' })),
}));
vi.mock('../../src/discovery/port.js', async (orig) => ({
  ...(await orig<typeof import('../../src/discovery/port.js')>()),
  // Port 3000 is busy (next dev in the fake machine).
  listenersOnPort: vi.fn(async (port: number) =>
    port === 3000 ? [{ port, address: '127.0.0.1', family: 4, pid: 4100 }] : [],
  ),
  waitForPortFree: vi.fn(async () => true),
}));

const { executeStop } = await import('../../src/actions/stop.js');
const { cleanCommand } = await import('../../src/commands/clean.js');
const { portCommand } = await import('../../src/commands/port.js');
const { runCommand } = await import('../../src/commands/run.js');

let out = '';
beforeEach(() => {
  out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    out += chunk.toString();
    return true;
  });
});
afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const base = { docker: false, idleHours: 4 };
const stoppedPids = () =>
  vi
    .mocked(executeStop)
    .mock.calls.flatMap(([plan]) => plan.targets.map((t) => t.pid))
    .sort();

describe('portwrangler <port> --kill', () => {
  it('stops nothing without a terminal unless --yes', async () => {
    expect(process.stdout.isTTY).toBeFalsy();
    expect(await portCommand(3000, { ...base, kill: true })).toBe(1);
    expect(executeStop).not.toHaveBeenCalled();
    expect(out).toContain('Add --yes');
    expect(await portCommand(3000, { ...base, kill: true, yes: true })).toBe(0);
    expect(stoppedPids()).toEqual([4000, 4100]);
  });

  it('refuses read-only and supervised services even with --yes --force', async () => {
    expect(await portCommand(22, { ...base, kill: true, yes: true, force: true })).toBe(1);
    expect(out).toContain('Owned by root');
    expect(await portCommand(6379, { ...base, kill: true, yes: true, force: true })).toBe(1);
    expect(out).toContain('brew services stop redis');
    expect(executeStop).not.toHaveBeenCalled();
  });
});

describe('portwrangler clean', () => {
  it('without a terminal only lists, unless --yes', async () => {
    expect(await cleanCommand(base)).toBe(0);
    expect(out).toContain('1 probably forgotten');
    expect(out).toContain('Nothing was stopped');
    expect(executeStop).not.toHaveBeenCalled();
  });

  it('--dry-run wins over --yes', async () => {
    expect(await cleanCommand({ ...base, yes: true, dryRun: true })).toBe(0);
    expect(executeStop).not.toHaveBeenCalled();
  });

  it('--yes stops only what is forgotten: never what is in use, read-only or supervised', async () => {
    expect(await cleanCommand({ ...base, yes: true })).toBe(0);
    expect(stoppedPids()).toEqual([5000]);
    expect(out).toContain('Stopped 1 of 1');
  });
});

// `run` is not available on Windows yet.
describe.skipIf(process.platform === 'win32')('portwrangler run with the port busy', () => {
  const cmd = [process.execPath, '-e', ''];

  it('stops nothing without a terminal: --on-busy defaults to fail', async () => {
    expect(await runCommand(cmd, { ...base, port: 3000 })).toBe(1);
    expect(out).toContain(':3000 is already in use');
    expect(out).toContain('Stopping it ends 2 processes');
    expect(executeStop).not.toHaveBeenCalled();
  });

  it('--on-busy stop still needs --yes without a terminal', async () => {
    expect(await runCommand(cmd, { ...base, port: 3000, onBusy: 'stop' })).toBe(1);
    expect(executeStop).not.toHaveBeenCalled();
    expect(out).toContain('Add --yes');
  });

  it('never runs sudo', async () => {
    expect(await runCommand(['sudo', 'npm', 'start'], base)).toBe(1);
    expect(out).toContain('never runs commands with sudo');
  });
});
