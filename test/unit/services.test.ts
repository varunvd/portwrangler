import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectDetector } from '../../src/project.js';
import { buildOverview, groupServices, type Service } from '../../src/services.js';
import type {
  ContainerInfo,
  ProcessInfo,
  RawConnection,
  RawListener,
  Snapshot,
  Supervisor,
} from '../../src/types.js';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'pw-services-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const home = join(tmp, 'home');

function files(base: string, map: Record<string, string>): string {
  for (const [rel, content] of Object.entries(map)) {
    const p = join(base, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return base;
}

const shop = files(join(home, 'code/shop'), {
  'package.json': '{"name":"shop-frontend"}',
  '.git/HEAD': 'ref: refs/heads/main\n',
  'docker-compose.yml': '',
});
const api = files(join(home, 'code/api'), { 'pyproject.toml': '[project]\nname = "orders-api"\n' });

const ME = 1000;
const HOUR = 3600;

function proc(pid: number, ppid: number, command: string, extra: Partial<ProcessInfo> = {}): ProcessInfo {
  return {
    pid,
    ppid,
    uid: ME,
    user: 'dev',
    cpuPercent: 0.1,
    rssBytes: 100 * 1024 * 1024,
    elapsedSec: 600,
    cpuTimeSec: 1,
    startedAt: `t${pid}`,
    command,
    ...extra,
  };
}

const L = (
  port: number,
  pid: number | null,
  address = '127.0.0.1',
  extra: Partial<RawListener> = {},
): RawListener => ({
  address,
  port,
  family: address.includes(':') ? 6 : 4,
  pid,
  ...extra,
});

function snapshot(parts: {
  procs: ProcessInfo[];
  listeners: RawListener[];
  connections?: RawConnection[];
  containers?: ContainerInfo[];
  supervisors?: [number, Supervisor][];
}): Snapshot {
  return {
    platform: 'linux',
    takenAt: 0,
    myUid: ME,
    listeners: parts.listeners,
    connections: parts.connections ?? [],
    processes: new Map(parts.procs.map((p) => [p.pid, p])),
    supervisors: new Map(parts.supervisors ?? []),
    containers: parts.containers ?? [],
    docker: 'ok',
    warnings: [],
  };
}

const terminal = proc(100, 1, '-zsh', { cwd: shop });

describe('buildOverview', () => {
  const procs = [
    terminal,
    proc(200, 100, 'npm run dev', { cwd: shop, elapsedSec: 5 * HOUR }),
    proc(201, 200, 'sh -c turbo run dev', { cwd: shop }),
    proc(202, 201, `node ${shop}/node_modules/.bin/turbo run dev`, { cwd: shop }),
    proc(210, 202, `node ${shop}/node_modules/.bin/next dev`, { cwd: shop, rssBytes: 300 * 1024 * 1024 }),
    proc(211, 210, 'next-server (v16.5.1)', { cwd: shop, rssBytes: 700 * 1024 * 1024, cpuPercent: 3 }),
    proc(220, 202, `node ${shop}/node_modules/.bin/storybook dev -p 6006`, { cwd: shop }),
    // gunicorn master + worker share one socket
    proc(300, 100, `${api}/.venv/bin/python ${api}/.venv/bin/gunicorn app:app`, {
      cwd: api,
      elapsedSec: 9 * HOUR,
    }),
    proc(301, 300, `${api}/.venv/bin/python ${api}/.venv/bin/gunicorn app:app`, {
      cwd: api,
      elapsedSec: 9 * HOUR,
    }),
    // forgotten script in no project
    proc(400, 1, 'python3 -m http.server 8000', { cwd: '/tmp', elapsedSec: 30 * HOUR }),
    // Homebrew service under launchd
    proc(500, 1, '/opt/homebrew/opt/postgresql@16/bin/postgres -D /opt/homebrew/var/postgresql@16', {
      cwd: '/',
      elapsedSec: 100 * HOUR,
    }),
    // Desktop app and a python interpreter that lives inside a .app bundle
    proc(600, 1, '/Applications/Slack.app/Contents/MacOS/Slack', { elapsedSec: 50 * HOUR }),
    proc(
      610,
      100,
      '/Library/Frameworks/Python.framework/Versions/3.12/Resources/Python.app/Contents/MacOS/Python -m http.server 9000',
      {
        cwd: api,
      },
    ),
    // System and other users
    proc(700, 1, '/usr/sbin/cupsd -l', { uid: ME }),
    proc(800, 1, '/usr/lib/postgresql/16/bin/postgres', { uid: 113, user: 'postgres' }),
    // Docker Desktop's port forwarder
    proc(900, 1, '/Applications/Docker.app/Contents/MacOS/com.docker.backend'),
  ];
  const containers: ContainerInfo[] = [
    {
      id: 'aaaaaaaaaaaa1111',
      name: 'shop-db-1',
      image: 'postgres:16-alpine',
      state: 'running',
      status: 'Up 6 hours',
      uptimeSec: 6 * HOUR,
      ports: [{ hostAddress: '0.0.0.0', hostPort: 5433, containerPort: 5432, protocol: 'tcp' }],
      labels: {},
      composeProject: 'shop',
      composeService: 'db',
      composeWorkingDir: shop,
    },
    {
      id: 'bbbbbbbbbbbb2222',
      name: 'loose_redis',
      image: 'redis:7',
      state: 'running',
      status: 'Up 1 hour',
      uptimeSec: HOUR,
      ports: [{ hostAddress: '127.0.0.1', hostPort: 6380, containerPort: 6379, protocol: 'tcp' }],
      labels: {},
    },
  ];
  const snap = snapshot({
    procs,
    containers,
    supervisors: [[500, { kind: 'launchd', label: 'homebrew.mxcl.postgresql@16' }]],
    listeners: [
      L(3000, 211, '::'),
      L(6006, 220),
      L(8001, 300, '0.0.0.0'),
      L(8001, 301, '0.0.0.0'),
      L(8000, 400, '0.0.0.0'),
      L(5432, 500, '::1'),
      L(55555, 600),
      L(9000, 610),
      L(631, 700),
      L(5432, 800, '0.0.0.0'),
      L(5433, 900, '*'),
      L(6380, null, '127.0.0.1'),
      L(22, null, '0.0.0.0'),
    ],
    connections: [
      { localPort: 3000, remotePort: 50000, pid: 211 },
      { localPort: 5433, remotePort: 50001, pid: 900 },
    ],
  });

  const build = (idleHours?: number) =>
    buildOverview(snap, { detector: new ProjectDetector(home), ...(idleHours ? { idleHours } : {}) });
  const byPort = (services: Service[], port: number) =>
    services.find((s) => s.ports.some((p) => p.port === port))!;

  it('groups by project with branch, and puts compose containers into their project', async () => {
    const o = await build();
    const shopGroup = o.groups.find((g) => g.name === 'shop-frontend')!;
    expect(shopGroup.kind).toBe('project');
    expect(shopGroup.project?.branch).toBe('main');
    expect(shopGroup.services.map((s) => s.name)).toEqual([
      'next dev',
      'db (docker: postgres)',
      'storybook dev -p 6006',
    ]);
    const apiGroup = o.groups.find((g) => g.name === 'orders-api')!;
    expect(apiGroup.services.map((s) => s.ports[0]!.port)).toEqual([8001, 9000]);
  });

  it('orders groups: projects, compose, other, services, apps, system', async () => {
    const o = await build();
    expect(o.groups.map((g) => g.kind)).toEqual([
      'project',
      'project',
      'compose',
      'other',
      'services',
      'apps',
      'system',
    ]);
    expect(o.groups.filter((g) => g.hiddenByDefault).map((g) => g.kind)).toEqual(['apps', 'system']);
  });

  it('names renamed processes after their launcher and records what restart would run', async () => {
    const o = await build();
    const next = byPort(o.services, 3000);
    expect(next.name).toBe('next dev');
    expect(next.pid).toBe(211);
    expect(next.launcher).toMatchObject({ pid: 200, pretty: 'npm run dev', cwd: shop });
    // next dev + next-server
    expect(next.memoryBytes).toBe(1000 * 1024 * 1024);
    expect(next.uptimeSec).toBe(5 * HOUR);
  });

  it('warns that services sharing a launcher stop together', async () => {
    const o = await build();
    const next = byPort(o.services, 3000);
    const sb = byPort(o.services, 6006);
    expect(next.launcher!.sharedWith).toEqual([sb.id]);
    expect(sb.launcher!.sharedWith).toEqual([next.id]);
  });

  it('folds pre-fork workers into their master', async () => {
    const o = await build();
    const g = o.services.filter((s) => s.ports.some((p) => p.port === 8001));
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ pid: 300, pids: [300, 301], name: 'gunicorn app:app' });
  });

  it('hands ports published by Docker to the container, with their activity', async () => {
    const o = await build();
    const db = byPort(o.services, 5433);
    expect(db.kind).toBe('container');
    expect(db.ports[0]!.activeConnections).toBe(1);
    expect(o.services.some((s) => s.pid === 900)).toBe(false);
    const loose = byPort(o.services, 6380);
    expect(loose).toMatchObject({ kind: 'container', name: 'loose_redis (docker: redis)' });
    expect(o.groups.find((g) => g.kind === 'compose')!.name).toBe('Docker containers');
  });

  it('categorises services and marks what is read-only', async () => {
    const o = await build();
    const brew = o.services.find((s) => s.pid === 500)!;
    expect(brew).toMatchObject({ category: 'service', supervisor: { kind: 'launchd' }, actionable: true });
    expect(o.services.find((s) => s.pid === 600)!.category).toBe('app');
    // An interpreter inside a .app bundle is still a dev server.
    expect(o.services.find((s) => s.pid === 610)!).toMatchObject({
      category: 'dev',
      name: 'python -m http.server 9000',
    });
    expect(o.services.find((s) => s.pid === 700)!).toMatchObject({ category: 'system', actionable: false });
    const other = o.services.find((s) => s.pid === 800)!;
    expect(other).toMatchObject({ category: 'system', actionable: false });
    expect(other.readOnlyReason).toContain('postgres');
    const hidden = byPort(o.services, 22);
    expect(hidden).toMatchObject({ category: 'system', actionable: false, pids: [] });
    expect(o.services.find((s) => s.pid === 400)!.category).toBe('dev');
  });

  it('keeps a renamed script with its project, even when its interpreter lives under /opt', async () => {
    // On Linux a process that renamed itself shows only its new name; its executable is still node.
    const o = await buildOverview(
      snapshot({
        procs: [
          proc(620, 1, 'hugo server -D --port 1313', {
            cwd: api,
            exe: '/opt/hostedtoolcache/node/22.12.0/x64/bin/node',
          }),
          proc(630, 1, '/opt/visual-studio-code/code --type=utility', {
            exe: '/opt/visual-studio-code/code',
          }),
        ],
        listeners: [L(1313, 620), L(45000, 630)],
      }),
      { detector: new ProjectDetector(home) },
    );
    expect(byPort(o.services, 1313)).toMatchObject({ category: 'dev', name: 'hugo server -D --port 1313' });
    expect(o.groups.find((g) => g.services.some((s) => s.pid === 620))!.kind).toBe('project');
    expect(byPort(o.services, 45000).category).toBe('app');
  });

  it('flags long-running services nobody is connected to as probably forgotten', async () => {
    const o = await build();
    const http = o.services.find((s) => s.pid === 400)!;
    expect(http.forgotten?.reason).toBe('running 30h, no open connections, not attached to a terminal');
    // Connected, too young, supervised, app or system: never flagged.
    expect(byPort(o.services, 3000).forgotten).toBeUndefined();
    expect(byPort(o.services, 6006).forgotten).toBeUndefined();
    expect(o.services.find((s) => s.pid === 500)!.forgotten).toBeUndefined();
    expect(o.services.find((s) => s.pid === 600)!.forgotten).toBeUndefined();
    expect(o.services.find((s) => s.pid === 800)!.forgotten).toBeUndefined();
    // gunicorn: 9h, idle
    expect(o.services.find((s) => s.pid === 300)!.forgotten?.reason).toMatch(
      /^running 9h, no open connections$/,
    );
    // The compose db has a connection; the loose redis is only 1h old.
    expect(byPort(o.services, 5433).forgotten).toBeUndefined();
    expect(byPort(o.services, 6380).forgotten).toBeUndefined();
  });

  it('respects a custom idle threshold', async () => {
    const o = await build(0.5);
    expect(byPort(o.services, 6380).forgotten?.reason).toBe('running 1h, no open connections');
  });

  it('does not flag a quiet service whose sibling (same launcher) is in use', async () => {
    const o = await build(0.5);
    expect(byPort(o.services, 6006).forgotten).toBeUndefined();
  });

  it('mentions CPU when a forgotten service still uses it', async () => {
    const busy = snapshot({
      procs: [proc(10, 1, 'node watcher.js', { cwd: '/tmp', elapsedSec: 10 * HOUR, cpuPercent: 18.5 })],
      listeners: [L(4000, 10)],
    });
    const o = await buildOverview(busy, { detector: new ProjectDetector(home) });
    expect(o.services[0]!.forgotten?.reason).toBe(
      'running 10h, no open connections, still using 18.5% CPU, not attached to a terminal',
    );
  });
});

describe('groupServices', () => {
  it('sorts services by port inside a group and groups case-insensitively by name', () => {
    const s = (id: string, port: number, extra: Partial<Service> = {}): Service => ({
      id,
      kind: 'process',
      category: 'dev',
      name: id,
      ports: [{ port, addresses: ['*'], local: true, activeConnections: 0 }],
      pids: [],
      actionable: true,
      ...extra,
    });
    const groups = groupServices([s('b', 9000), s('a', 3000), s('c', 80, { category: 'service' })]);
    expect(groups.map((g) => [g.kind, g.services.map((x) => x.id)])).toEqual([
      ['other', ['a', 'b']],
      ['services', ['c']],
    ]);
  });
});
