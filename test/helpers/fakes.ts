import type { PortBinding } from '../../src/model.js';
import { groupServices, type Service } from '../../src/services.js';
import type { ManagedEntry } from '../../src/state.js';
import type { ProcessInfo, Snapshot } from '../../src/types.js';
import type { View } from '../../src/ui/rows.js';

/** Fake data for the screen and the actions: a made-up machine, no real processes. */

export const ME = 501;

export function proc(
  pid: number,
  ppid: number,
  command: string,
  extra: Partial<ProcessInfo> = {},
): ProcessInfo {
  return {
    pid,
    ppid,
    uid: ME,
    user: 'dev',
    cpuPercent: 0.2,
    rssBytes: 50 * 1024 * 1024,
    elapsedSec: 600,
    cpuTimeSec: 1,
    startedAt: `start-${pid}`,
    command,
    ...extra,
  };
}

export function snapshot(procs: ProcessInfo[], extra: Partial<Snapshot> = {}): Snapshot {
  return {
    platform: 'darwin',
    takenAt: 1_800_000_000_000,
    myUid: ME,
    listeners: [],
    connections: [],
    processes: new Map(procs.map((p) => [p.pid, p])),
    supervisors: new Map(),
    containers: [],
    docker: 'ok',
    warnings: [],
    ...extra,
  };
}

export function bind(port: number, extra: Partial<PortBinding> = {}): PortBinding {
  return { port, addresses: ['127.0.0.1'], local: true, activeConnections: 0, ...extra };
}

export function svc(partial: Partial<Service> & Pick<Service, 'id' | 'name'>): Service {
  return { kind: 'process', category: 'dev', ports: [], pids: [], actionable: true, ...partial };
}

export function viewOf(services: Service[], snap: Snapshot, managed = new Map<string, ManagedEntry>()): View {
  return {
    snapshot: snap,
    overview: {
      platform: snap.platform,
      takenAt: snap.takenAt,
      groups: groupServices(services),
      services,
      docker: snap.docker,
      warnings: snap.warnings,
    },
    managed,
  };
}

const shop = { root: '/projects/shop', name: 'shop-frontend', kind: 'node' as const, branch: 'main' };
const api = { root: '/projects/api', name: 'orders-api', kind: 'python' as const, branch: 'feature/x' };

/**
 * A small machine: a Next.js app started with "npm run dev" plus Storybook, a
 * forgotten API, a compose Postgres, a Homebrew Redis and a read-only sshd.
 */
export function machine() {
  // Each server's memory is its service's memory below; the "npm run dev" launcher holds 50 MB more.
  const procs = [
    proc(4000, 900, 'npm run dev', { cwd: shop.root }),
    proc(4100, 4000, 'node /projects/shop/node_modules/.bin/next dev', {
      cwd: shop.root,
      rssBytes: 300 * 1024 * 1024,
    }),
    proc(4200, 900, 'node /projects/shop/node_modules/.bin/storybook dev -p 6006', {
      cwd: shop.root,
      rssBytes: 200 * 1024 * 1024,
    }),
    proc(5000, 1, '/usr/bin/python3 -m uvicorn app:app --port 8000', {
      cwd: api.root,
      elapsedSec: 9 * 86400,
      rssBytes: 80 * 1024 * 1024,
    }),
    proc(6000, 1, '/opt/homebrew/opt/redis/bin/redis-server 127.0.0.1:6379', { rssBytes: 10 * 1024 * 1024 }),
    proc(22, 1, '/usr/sbin/sshd', { uid: 0, user: 'root' }),
  ];
  const snap = snapshot(procs, {
    supervisors: new Map([[6000, { kind: 'launchd' as const, label: 'homebrew.mxcl.redis' }]]),
  });
  const launcher = (pid: number) => ({
    pid,
    command: 'npm run dev',
    pretty: 'npm run dev',
    startedAt: `start-${pid}`,
    sharedWith: [],
  });
  const services: Service[] = [
    svc({
      id: 'pid:4100',
      name: 'next dev',
      ports: [bind(3000, { activeConnections: 2 })],
      pid: 4100,
      pids: [4100],
      uid: ME,
      user: 'dev',
      cwd: shop.root,
      memoryBytes: 300 * 1024 * 1024,
      uptimeSec: 7200,
      cpuPercent: 0.4,
      launcher: launcher(4000),
      project: shop,
    }),
    svc({
      id: 'pid:4200',
      name: 'storybook dev -p 6006',
      ports: [bind(6006)],
      pid: 4200,
      pids: [4200],
      uid: ME,
      cwd: shop.root,
      memoryBytes: 200 * 1024 * 1024,
      uptimeSec: 7000,
      project: shop,
    }),
    svc({
      id: 'pid:5000',
      name: 'uvicorn app:app --port 8000',
      ports: [bind(8000)],
      pid: 5000,
      pids: [5000],
      uid: ME,
      cwd: api.root,
      memoryBytes: 80 * 1024 * 1024,
      uptimeSec: 9 * 86400,
      project: api,
      forgotten: { reason: 'running 9d, no open connections' },
    }),
    svc({
      id: 'container:abc123def456',
      kind: 'container',
      category: 'container',
      name: 'db (docker: postgres)',
      ports: [bind(5432, { addresses: ['0.0.0.0'] })],
      uptimeSec: 3 * 3600,
      container: {
        id: 'abc123def4567890',
        name: 'shop-db-1',
        image: 'postgres:16',
        status: 'Up 3 hours',
        composeProject: 'shop',
        composeService: 'db',
      },
    }),
    svc({
      id: 'pid:6000',
      category: 'service',
      name: 'redis-server 127.0.0.1:6379',
      ports: [bind(6379)],
      pid: 6000,
      pids: [6000],
      uid: ME,
      memoryBytes: 10 * 1024 * 1024,
      supervisor: { kind: 'launchd', label: 'homebrew.mxcl.redis' },
    }),
    svc({
      id: 'pid:22',
      category: 'system',
      name: 'sshd',
      ports: [bind(22, { addresses: ['0.0.0.0'] })],
      pid: 22,
      pids: [22],
      uid: 0,
      user: 'root',
      actionable: false,
      readOnlyReason: 'Owned by root; PortWrangler only acts on your own processes.',
    }),
  ];
  return { snap, services, view: viewOf(services, snap) };
}
