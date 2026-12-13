import { describe, expect, it } from 'vitest';
import { buildProcessEntries, shortName } from '../../src/model.js';
import type { ProcessInfo, Snapshot } from '../../src/types.js';

const proc = (pid: number, command: string, extra: Partial<ProcessInfo> = {}): ProcessInfo => ({
  pid,
  ppid: 1,
  uid: 501,
  user: 'dev',
  cpuPercent: 0,
  rssBytes: 1024,
  elapsedSec: 10,
  cpuTimeSec: 1,
  startedAt: 'x',
  command,
  ...extra,
});

describe('buildProcessEntries', () => {
  const snapshot: Snapshot = {
    platform: 'darwin',
    takenAt: 0,
    myUid: 501,
    supervisors: new Map(),
    containers: [],
    docker: 'missing',
    warnings: [],
    listeners: [
      { address: '*', port: 3000, family: 6, pid: 10, processName: 'node' },
      { address: '0.0.0.0', port: 3000, family: 4, pid: 10, processName: 'node' },
      { address: '127.0.0.1', port: 6006, family: 4, pid: 10, processName: 'node' },
      { address: '192.168.1.5', port: 9000, family: 4, pid: 20 },
      { address: '::', port: 22, family: 6, pid: null },
      { address: '0.0.0.0', port: 53, family: 4, pid: null, uid: 102 },
    ],
    connections: [
      { localPort: 3000, remotePort: 50000, pid: 10 },
      { localPort: 3000, remotePort: 50001, pid: 10 },
      { localPort: 50000, remotePort: 3000, pid: 99 },
    ],
    processes: new Map([
      [10, proc(10, 'node /app/node_modules/.bin/next dev')],
      [20, proc(20, '/usr/local/bin/my-server --flag', { exe: '/usr/local/bin/my-server' })],
    ]),
  };
  const entries = buildProcessEntries(snapshot);

  it('merges IPv4 and IPv6 sockets of the same port and counts active connections', () => {
    const node = entries.find((e) => e.pid === 10)!;
    expect(node.ports).toEqual([
      { port: 3000, addresses: ['*', '0.0.0.0'], local: true, activeConnections: 2 },
      { port: 6006, addresses: ['127.0.0.1'], local: true, activeConnections: 0 },
    ]);
    expect(node.name).toBe('node');
  });

  it('marks LAN-only listeners as not local', () => {
    expect(entries.find((e) => e.pid === 20)!.ports[0]!.local).toBe(false);
  });

  it('keeps hidden owners separate per port and sorts by port', () => {
    const hidden = entries.filter((e) => e.pid === null);
    expect(hidden.map((e) => e.ports[0]!.port)).toEqual([22, 53]);
    expect(hidden[1]!.socketUid).toBe(102);
    expect(entries.map((e) => e.ports[0]!.port)).toEqual([22, 53, 3000, 9000]);
  });

  it('derives short names from the executable or the command', () => {
    expect(shortName(proc(1, '/usr/bin/python3 -m http.server'))).toBe('python3');
    expect(shortName(proc(1, 'x', { exe: '/a/b/ruby' }))).toBe('ruby');
    expect(shortName(undefined)).toBe('unknown');
  });
});
