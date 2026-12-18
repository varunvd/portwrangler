import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRestart, planRestart } from '../../src/actions/restart.js';
import { executeStop, planStop } from '../../src/actions/stop.js';
import { takeSnapshot } from '../../src/discovery/index.js';
import { waitForPortFree, waitForPortListening } from '../../src/discovery/port.js';
import { buildOverview } from '../../src/services.js';
import { readRegistry } from '../../src/state.js';
import {
  freePort,
  makeProject,
  startServerViaLauncher,
  stopAll,
  waitForExit,
  type TestServer,
} from '../helpers/servers.js';

/** A server that takes its port as an argument, so a restart reuses it on every platform. */
const SERVE_ARG = `
const http = require('node:http');
const srv = http.createServer((_q, r) => r.end('ok'));
srv.listen(Number(process.argv[2]), '127.0.0.1', () => console.log('listening on ' + srv.address().port));
setInterval(() => {}, 1 << 30);
`;

const home = mkdtempSync(join(tmpdir(), 'pw-home-'));
const savedHome = process.env.PORTWRANGLER_HOME;
const servers: TestServer[] = [];
const dirs: string[] = [];
const extraPids: number[] = [];

beforeAll(() => {
  process.env.PORTWRANGLER_HOME = home;
});
afterAll(async () => {
  for (const pid of extraPids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  await stopAll(servers, dirs);
  rmSync(home, { recursive: true, force: true });
  if (savedHome === undefined) delete process.env.PORTWRANGLER_HOME;
  else process.env.PORTWRANGLER_HOME = savedHome;
});

async function serviceOn(port: number) {
  const snap = await takeSnapshot({ docker: false });
  const overview = await buildOverview(snap, { idleHours: 1000 });
  const svc = overview.services.find((s) => s.ports.some((p) => p.port === port));
  if (!svc) throw new Error(`nothing found on :${port}`);
  return { snap, overview, svc };
}

describe.skipIf(process.platform === 'win32')('acting on real processes', () => {
  it('stops a server and the launcher that started it, and frees the port', async () => {
    const dir = makeProject('pw-stop');
    dirs.push(dir);
    const server = await startServerViaLauncher(dir);
    servers.push(server);
    const { snap, overview, svc } = await serviceOn(server.port);
    expect(svc.launcher?.pid).toBe(server.child.pid);

    const res = planStop(svc, snap, overview.services);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.plan.targets.map((t) => t.pid)).toEqual(
      expect.arrayContaining([server.child.pid, server.pid]),
    );
    expect(await executeStop(res.plan)).toEqual({ status: 'stopped' });
    expect(await waitForPortFree(server.port, 5000)).toBe(true);
    await waitForExit(server.child);
  });

  it('restarts a server with its own command in its own folder, and keeps its logs', async () => {
    const dir = makeProject('pw-restart', { extraFiles: { 'serve.cjs': SERVE_ARG } });
    dirs.push(dir);
    const port = await freePort();
    const child = spawn(process.execPath, ['serve.cjs', String(port)], { cwd: dir, stdio: 'ignore' });
    extraPids.push(child.pid!);
    expect((await waitForPortListening(port, 10_000)).length).toBeGreaterThan(0);

    const { snap, overview, svc } = await serviceOn(port);
    const readEnviron =
      process.platform === 'linux' ? (await import('../../src/discovery/linux.js')).readEnviron : undefined;
    const res = await planRestart(svc, snap, overview.services, readEnviron ? { readEnviron } : {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.plan.argv.slice(1)).toEqual(['serve.cjs', String(port)]);
    expect(res.plan.cwd).toBe(dir);

    const result = await executeRestart(res.plan);
    expect(result.status).toBe('started');
    if (result.status !== 'started') return;
    extraPids.push(result.pid);
    await waitForExit(child);

    const listeners = await waitForPortListening(port, 10_000);
    expect(listeners.map((l) => l.pid)).toContain(result.pid);
    const entry = readRegistry().find((e) => e.pid === result.pid);
    expect(entry).toMatchObject({ argv: res.plan.argv, cwd: dir, logFile: result.logFile });
    // The new process's output goes to the log file.
    for (let i = 0; i < 50 && !readFileSync(result.logFile, 'utf8').includes('listening on'); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const log = readFileSync(result.logFile, 'utf8');
    expect(log).toContain(`portwrangler restart: ${res.plan.commandText}`);
    expect(log).toContain(`listening on ${port}`);

    // The restarted process is now one PortWrangler knows: restart uses the exact saved command.
    const again = await serviceOn(port);
    const res2 = await planRestart(again.svc, again.snap, again.overview.services);
    expect(res2.ok && res2.plan.source).toBe('managed');
  });

  it('knows a server started with npm run dev was started by npm, and would re-run it', async () => {
    const dir = makeProject('npm-app', {
      manifest: {
        'package.json': JSON.stringify({
          name: 'npm-app',
          version: '0.0.0',
          private: true,
          // Port 0: the server picks a free port itself, so no other test can take it first.
          scripts: { dev: 'node serve.cjs 0' },
        }),
      },
      extraFiles: { 'serve.cjs': SERVE_ARG },
    });
    dirs.push(dir);
    // Its own process group, so npm, its shell and the server can all be stopped at the end.
    const npm = spawn('npm', ['run', 'dev'], {
      cwd: dir,
      env: { ...process.env, npm_config_update_notifier: 'false' },
      stdio: ['ignore', 'pipe', 'inherit'],
      detached: true,
    });
    try {
      const port = await new Promise<number>((resolve, reject) => {
        let out = '';
        const timer = setTimeout(() => reject(new Error(`npm run dev did not start: ${out}`)), 15_000);
        npm.stdout!.on('data', (d: Buffer) => {
          out += d.toString();
          const m = /listening on (\d+)/.exec(out);
          if (m) {
            clearTimeout(timer);
            resolve(Number(m[1]));
          }
        });
      });
      expect((await waitForPortListening(port, 10_000)).length).toBeGreaterThan(0);
      const { snap, overview, svc } = await serviceOn(port);
      expect(svc.launcher?.pid).toBe(npm.pid);
      expect(svc.project?.name).toBe('npm-app');
      const readEnviron =
        process.platform === 'linux' ? (await import('../../src/discovery/linux.js')).readEnviron : undefined;
      const res = await planRestart(svc, snap, overview.services, readEnviron ? { readEnviron } : {});
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.plan.argv).toEqual(['npm', 'run', 'dev']);
      expect(res.plan.cwd).toBe(dir);
    } finally {
      try {
        process.kill(-npm.pid!, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  });

  it('never offers to stop another user’s process', async () => {
    const snap = await takeSnapshot({ docker: false });
    const overview = await buildOverview(snap);
    for (const s of overview.services.filter((x) => x.uid !== undefined && x.uid !== snap.myUid)) {
      expect(s.actionable).toBe(false);
      expect(planStop(s, snap, overview.services).ok).toBe(false);
    }
  });
});
