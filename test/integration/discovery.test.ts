import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processInfo, takeSnapshot } from '../../src/discovery/index.js';
import { buildProcessEntries } from '../../src/model.js';
import {
  makeProject,
  startOrphanServer,
  startServer,
  stopAll,
  waitForExit,
  type TestServer,
} from '../helpers/servers.js';

const supported = process.platform === 'darwin' || process.platform === 'linux';

describe.runIf(supported)('discovery on a real machine', () => {
  const servers: TestServer[] = [];
  const dirs: string[] = [];
  let shopA: TestServer;
  let shopB: TestServer;
  let api: TestServer;

  beforeAll(async () => {
    const shop = makeProject('shop-frontend');
    const apiDir = makeProject('orders-api');
    dirs.push(shop, apiDir);
    [shopA, shopB, api] = await Promise.all([startServer(shop), startServer(shop), startServer(apiDir)]);
    servers.push(shopA, shopB, api);
  });

  afterAll(() => stopAll(servers, dirs));

  it('finds every throwaway server with its pid, port and working directory', async () => {
    const snap = await takeSnapshot();
    const entries = buildProcessEntries(snap);
    for (const s of servers) {
      const e = entries.find((x) => x.pid === s.pid);
      expect(e, `server on :${s.port}`).toBeDefined();
      expect(e!.ports.map((p) => p.port)).toEqual([s.port]);
      expect(e!.ports[0]!.local).toBe(true);
      expect(e!.process?.uid).toBe(process.getuid!());
      expect(e!.process?.command).toContain('server.cjs');
      expect(e!.process?.rssBytes).toBeGreaterThan(0);
    }
    expect(entries.find((x) => x.pid === shopA.pid)!.process!.cwd).toBe(dirs[0]);
    expect(entries.find((x) => x.pid === api.pid)!.process!.cwd).toBe(dirs[1]);
  });

  it('counts an open client connection as activity', async () => {
    const http = await import('node:http');
    const agent = new http.Agent({ keepAlive: true });
    await new Promise<void>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: api.port, agent }, (res) => {
          res.resume();
          res.on('end', () => resolve());
        })
        .on('error', reject);
    });
    const entries = buildProcessEntries(await takeSnapshot());
    expect(entries.find((x) => x.pid === api.pid)!.ports[0]!.activeConnections).toBeGreaterThanOrEqual(1);
    agent.destroy();
  });

  it('returns process details for arbitrary pids', async () => {
    const info = await processInfo([process.pid]);
    expect(info.get(process.pid)?.uid).toBe(process.getuid!());
    expect(info.get(process.pid)?.startedAt).toBeTruthy();
  });

  it('no longer lists a server after it is stopped', async () => {
    shopB.child.kill('SIGTERM');
    await waitForExit(shopB.child);
    const entries = buildProcessEntries(await takeSnapshot());
    expect(entries.some((x) => x.pid === shopB.pid)).toBe(false);
    expect(entries.some((x) => x.pid === shopA.pid)).toBe(true);
  });

  it('takes a snapshot in well under a second', async () => {
    const t0 = performance.now();
    await takeSnapshot();
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it('makes processes look older only when the demo clock shift is set', async () => {
    const real = (await takeSnapshot({ docker: false })).processes.get(process.pid);
    process.env.PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS = '2';
    try {
      const shifted = (await takeSnapshot({ docker: false })).processes.get(process.pid);
      expect(real).toBeDefined();
      expect(shifted!.elapsedSec - real!.elapsedSec).toBeGreaterThanOrEqual(7200);
      expect(shifted!.elapsedSec - real!.elapsedSec).toBeLessThan(7200 + 60);
      expect(shifted!.startedAt).toBe(real!.startedAt);
    } finally {
      delete process.env.PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS;
    }
  });

  it('does not take a server whose parent exited for a systemd service', async () => {
    const dir = makeProject('left-running');
    dirs.push(dir);
    const orphan = await startOrphanServer(dir);
    try {
      const snap = await takeSnapshot({ docker: false });
      expect(snap.processes.get(orphan.pid), 'the orphaned server').toBeDefined();
      expect(snap.supervisors.has(orphan.pid)).toBe(false);
    } finally {
      process.kill(orphan.pid, 'SIGKILL');
    }
  });
});
