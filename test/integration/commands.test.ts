import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stopAllForgotten } from '../../src/commands/clean.js';
import { portCommand } from '../../src/commands/port.js';
import { runCommand } from '../../src/commands/run.js';
import { isRunning } from '../../src/discovery/alive.js';
import { listenersOnPort, waitForPortFree, waitForPortListening } from '../../src/discovery/port.js';
import { readRegistry } from '../../src/state.js';
import { loadView } from '../../src/ui/actions.js';
import { forgottenServices } from '../../src/ui/rows.js';
import {
  freePort,
  makeProject,
  startServer,
  stopAll,
  waitForExit,
  type TestServer,
} from '../helpers/servers.js';

/** A server that listens on $PORT, like most dev servers. */
const PORT_SERVER = `
const http = require('node:http');
const srv = http.createServer((_q, r) => r.end('ok'));
srv.listen(Number(process.env.PORT), '127.0.0.1', () => console.log('ready on ' + srv.address().port));
setInterval(() => {}, 1 << 30);
`;

const home = mkdtempSync(join(tmpdir(), 'pw-home-'));
const saved = { home: process.env.PORTWRANGLER_HOME, port: process.env.PORT };
const servers: TestServer[] = [];
const dirs: string[] = [];
let output = '';

beforeAll(() => {
  process.env.PORTWRANGLER_HOME = home;
});
afterEach(() => {
  vi.restoreAllMocks();
  if (saved.port === undefined) delete process.env.PORT;
  else process.env.PORT = saved.port;
});
afterAll(async () => {
  // Anything `run` started and left registered.
  for (const e of readRegistry()) {
    try {
      process.kill(e.pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  await stopAll(servers, dirs);
  rmSync(home, { recursive: true, force: true });
  if (saved.home === undefined) delete process.env.PORTWRANGLER_HOME;
  else process.env.PORTWRANGLER_HOME = saved.home;
});

/** Captures what a command prints. */
function capture() {
  output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    output += chunk.toString();
    return true;
  });
}

function project(name: string) {
  const dir = makeProject(name, { extraFiles: { 'port-server.cjs': PORT_SERVER } });
  dirs.push(dir);
  return dir;
}

async function busyServer(dir: string, port?: number) {
  const s = await startServer(dir, port ?? (await freePort()));
  servers.push(s);
  return s;
}

const base = { docker: false, idleHours: 4 };

describe.skipIf(process.platform === 'win32')('commands on real processes', () => {
  it('portwrangler <port> describes what listens, and exits 1 for a free port', async () => {
    const dir = project('pw-lookup');
    const s = await busyServer(dir);
    capture();
    expect(await portCommand(s.port, { ...base, json: true })).toBe(0);
    const doc = JSON.parse(output) as { free: boolean; services: { pid: number; cwd: string }[] };
    expect(doc.free).toBe(false);
    expect(doc.services[0]!.pid).toBe(s.pid);
    expect(doc.services[0]!.cwd).toBe(dir);

    capture();
    expect(await portCommand(s.port, base)).toBe(0);
    expect(output).toContain(`:${s.port} is used by`);
    expect(output).toContain(`(pid ${s.pid})`);

    capture();
    expect(await portCommand(await freePort(), base)).toBe(1);
    expect(output).toContain('is free');
  });

  it('portwrangler <port> --kill does nothing without a terminal or --yes, and stops with --yes', async () => {
    const dir = project('pw-kill');
    const s = await busyServer(dir);
    capture();
    expect(await portCommand(s.port, { ...base, kill: true })).toBe(1);
    expect(output).toContain('Add --yes');
    expect(isRunning(s.pid)).toBe(true);

    capture();
    expect(await portCommand(s.port, { ...base, kill: true, yes: true })).toBe(0);
    expect(output).toContain('Stopped');
    await waitForExit(s.child);
    expect(await waitForPortFree(s.port, 5000)).toBe(true);
  });

  it('run --on-busy fail leaves the port and its owner alone', async () => {
    const dir = project('pw-run-fail');
    const s = await busyServer(dir);
    process.env.PORT = String(s.port);
    capture();
    expect(
      await runCommand([process.execPath, 'port-server.cjs'], { ...base, cwd: dir, onBusy: 'fail' }),
    ).toBe(1);
    expect(output).toContain(`:${s.port} is already in use`);
    expect(output).toContain('Nothing was started');
    expect(isRunning(s.pid)).toBe(true);
  });

  it('run --on-busy next starts the command on the next free port and remembers it', async () => {
    const dir = project('pw-run-next');
    const s = await busyServer(dir);
    process.env.PORT = String(s.port);
    capture();
    const code = await runCommand([process.execPath, 'port-server.cjs'], {
      ...base,
      cwd: dir,
      onBusy: 'next',
      detach: true,
    });
    expect(output).toMatch(/Starting on :\d+ instead/);
    expect(code).toBe(0);
    const moved = Number(/Starting on :(\d+) instead/.exec(output)![1]);
    expect(moved).toBeGreaterThan(s.port);
    expect((await waitForPortListening(moved, 10_000)).length).toBeGreaterThan(0);
    expect(isRunning(s.pid)).toBe(true); // the busy one is untouched

    const entry = readRegistry().find((e) => e.cwd === dir);
    expect(entry?.argv).toEqual([process.execPath, 'port-server.cjs']);
    expect(entry && (await listenersOnPort(moved)).some((l) => l.pid === entry.pid)).toBe(true);
    process.kill(entry!.pid, 'SIGTERM');
    expect(await waitForPortFree(moved, 5000)).toBe(true);
  });

  it('run --on-busy stop --yes stops what holds the port, then starts there', async () => {
    const dir = project('pw-run-stop');
    const s = await busyServer(dir);
    process.env.PORT = String(s.port);
    capture();
    const code = await runCommand([process.execPath, 'port-server.cjs'], {
      ...base,
      cwd: dir,
      onBusy: 'stop',
      yes: true,
      detach: true,
    });
    expect(output).toContain('Stopping it ends 1 process');
    expect(code).toBe(0);
    await waitForExit(s.child);
    const entry = readRegistry().find((e) => e.cwd === dir);
    expect(entry).toBeDefined();
    expect((await listenersOnPort(s.port)).map((l) => l.pid)).toContain(entry!.pid);
    process.kill(entry!.pid, 'SIGTERM');
    expect(await waitForPortFree(s.port, 5000)).toBe(true);
  });

  it('clean --yes stops forgotten servers and reports the memory freed', async () => {
    const dir = project('pw-clean');
    const s = await busyServer(dir);
    await new Promise((r) => setTimeout(r, 1200));
    // Only ever act on this test's own server, whatever else runs on the machine.
    const view = await loadView({ docker: false, idleHours: 0.0001 });
    const mine = forgottenServices(view).filter((x) => x.pid === s.pid);
    expect(mine).toHaveLength(1);
    capture();
    expect(await stopAllForgotten(mine, view, false)).toBe(0);
    expect(output).toMatch(/Stopped 1 of 1, about \d+(\.\d)? MB freed\./);
    await waitForExit(s.child);
  });
});
