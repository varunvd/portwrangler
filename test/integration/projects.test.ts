import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { takeSnapshot } from '../../src/discovery/index.js';
import { buildOverview, type Overview, type Service } from '../../src/services.js';
import {
  makeProject,
  startServer,
  startServerViaLauncher,
  stopAll,
  type TestServer,
} from '../helpers/servers.js';

const supported = process.platform === 'darwin' || process.platform === 'linux';

describe.runIf(supported)('projects and grouping on a real machine', () => {
  const servers: TestServer[] = [];
  const dirs: string[] = [];
  let shop: string;
  let api: string;
  let loose: string;
  let direct: TestServer;
  let viaLauncher: TestServer;
  let apiServer: TestServer;
  let looseServer: TestServer;
  let agent: http.Agent;
  let overview: Overview;

  const find = (s: TestServer): Service => {
    const svc = overview.services.find((x) => x.pid === s.pid);
    if (!svc) throw new Error(`no service for pid ${s.pid} on :${s.port}`);
    return svc;
  };

  beforeAll(async () => {
    shop = makeProject('pw-shop', { branch: 'feature/demo' });
    api = makeProject('pw-api', { manifest: { 'pyproject.toml': '[project]\nname = "pw-api"\n' } });
    loose = makeProject('pw-loose', { manifest: {} });
    dirs.push(shop, api, loose);
    [direct, viaLauncher, apiServer, looseServer] = await Promise.all([
      startServer(shop),
      startServerViaLauncher(shop),
      startServer(api),
      startServer(loose),
    ]);
    servers.push(direct, viaLauncher, apiServer, looseServer);

    // Keep one connection open to the api server so it counts as in use.
    agent = new http.Agent({ keepAlive: true });
    await new Promise<void>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: apiServer.port, agent }, (res) => {
          res.resume();
          res.on('end', () => resolve());
        })
        .on('error', reject);
    });
    // Let every server pass a tiny idle threshold.
    await new Promise((r) => setTimeout(r, 1500));
    overview = await buildOverview(await takeSnapshot({ docker: false }), { idleHours: 1 / 3600 });
  });

  afterAll(async () => {
    agent?.destroy();
    await stopAll(servers, dirs);
  });

  it('groups both shop servers under the project, with its git branch', () => {
    const group = overview.groups.find((g) => g.project?.root === shop);
    expect(group).toBeDefined();
    expect(group!.name).toBe('pw-shop');
    expect(group!.project!.branch).toBe('feature/demo');
    expect(group!.services.map((s) => s.pid).sort()).toEqual([direct.pid, viaLauncher.pid].sort());
  });

  it('follows the launcher chain (nodemon -> sh -c -> node) to find what restart would run', () => {
    const svc = find(viaLauncher);
    expect(svc.name).toBe('node server.cjs');
    expect(svc.launcher?.pid).toBe(viaLauncher.child.pid);
    expect(svc.launcher?.pretty).toMatch(/^nodemon /);
    expect(svc.launcher?.cwd).toBe(shop);
    expect(find(direct).launcher?.pid).toBe(direct.pid);
  });

  it('detects non-Node projects and leaves folders without a manifest in Other', () => {
    expect(find(apiServer).project?.name).toBe('pw-api');
    const other = overview.groups.find((g) => g.kind === 'other');
    expect(other?.services.some((s) => s.pid === looseServer.pid)).toBe(true);
  });

  it('flags idle servers as probably forgotten but not the one in use', () => {
    expect(find(direct).forgotten?.reason).toMatch(/^running \d+s, no open connections/);
    expect(find(looseServer).forgotten).toBeDefined();
    expect(find(apiServer).forgotten).toBeUndefined();
  });

  it('reports memory and uptime for every server', () => {
    for (const s of servers) {
      const svc = find(s);
      expect(svc.memoryBytes).toBeGreaterThan(1024 * 1024);
      expect(svc.uptimeSec).toBeGreaterThanOrEqual(1);
      expect(svc.actionable).toBe(true);
      expect(svc.category).toBe('dev');
    }
  });
});
