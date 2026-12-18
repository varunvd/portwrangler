import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { browserHost, familyOf, isLocalReachable, splitHostPort } from '../../src/discovery/address.js';
import { parseLsofCwd, parseLsofSockets } from '../../src/discovery/lsof.js';
import { compressIpv6, parseProcNetTcp, procNetToSockets } from '../../src/discovery/procnet.js';
import {
  formatArgv,
  parseBootTime,
  parseCmdline,
  parsePasswd,
  parseProcStat,
  parseProcStatus,
  processTitle,
} from '../../src/discovery/procfs.js';
import { parseDuration, parsePs, parsePsComm } from '../../src/discovery/ps.js';
import { parseSs } from '../../src/discovery/ss.js';
import { parseNetstat, parseTasklist } from '../../src/discovery/windows.js';

const fx = (p: string) => readFileSync(fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url)), 'utf8');

describe('address helpers', () => {
  it('splits host and port in all the forms the tools print', () => {
    expect(splitHostPort('*:3000')).toEqual({ host: '*', port: 3000 });
    expect(splitHostPort('[::1]:5173')).toEqual({ host: '::1', port: 5173 });
    expect(splitHostPort('127.0.0.53%lo:53')).toEqual({ host: '127.0.0.53', port: 53 });
    expect(splitHostPort('[::ffff:127.0.0.1]:8080')).toEqual({ host: '::ffff:127.0.0.1', port: 8080 });
    expect(splitHostPort('0.0.0.0:*')).toBeNull();
    expect(splitHostPort('nope')).toBeNull();
  });
  it('knows which listeners are reachable from localhost', () => {
    expect(isLocalReachable('*')).toBe(true);
    expect(isLocalReachable('::')).toBe(true);
    expect(isLocalReachable('127.0.0.1')).toBe(true);
    expect(isLocalReachable('192.168.1.10')).toBe(false);
    expect(familyOf('::1')).toBe(6);
    expect(familyOf('::ffff:127.0.0.1')).toBe(4);
    expect(browserHost('::1')).toBe('localhost');
    expect(browserHost('127.0.0.2')).toBe('127.0.0.2');
    expect(browserHost('*')).toBe('localhost');
  });
});

describe('lsof (macOS)', () => {
  const { listeners, connections } = parseLsofSockets(fx('darwin/lsof-sockets.txt'));

  it('finds listeners with pid, family and process name', () => {
    expect(listeners).toContainEqual({ address: '*', port: 3000, family: 6, pid: 4123, processName: 'node' });
    expect(listeners).toContainEqual({
      address: '127.0.0.1',
      port: 6006,
      family: 4,
      pid: 4123,
      processName: 'node',
    });
    expect(listeners.filter((l) => l.port === 7000)).toHaveLength(2);
    expect(listeners.filter((l) => l.port === 5432).map((l) => l.family)).toEqual([6, 4]);
  });

  it('separates established connections from listeners', () => {
    expect(listeners.some((l) => l.port === 51234 || l.port === 443)).toBe(false);
    expect(connections).toContainEqual({ localPort: 3000, remotePort: 51234, pid: 4123 });
    expect(connections).toContainEqual({ localPort: 51234, remotePort: 443, pid: 4200 });
  });

  it('parses working directories', () => {
    const cwd = parseLsofCwd(fx('darwin/lsof-cwd.txt'));
    expect(cwd.get(4123)).toBe('/Users/dev/code/shop-frontend');
    expect(cwd.get(607)).toBe('/');
  });

  it('handles empty output', () => {
    expect(parseLsofSockets('')).toEqual({ listeners: [], connections: [] });
  });
});

describe('ps', () => {
  it('parses durations from macOS and Linux', () => {
    expect(parseDuration('45:10')).toBe(45 * 60 + 10);
    expect(parseDuration('03:12:45')).toBe(3 * 3600 + 12 * 60 + 45);
    expect(parseDuration('2-04:00:01')).toBe(2 * 86400 + 4 * 3600 + 1);
    expect(parseDuration('134:09.96')).toBeCloseTo(134 * 60 + 9.96);
    expect(parseDuration('231-11:24:37')).toBe(231 * 86400 + 11 * 3600 + 24 * 60 + 37);
  });

  it('parses process rows including commands with spaces', () => {
    const procs = parsePs(fx('darwin/ps.txt'));
    expect(procs.size).toBe(4);
    const node = procs.get(4123)!;
    expect(node).toMatchObject({
      pid: 4123,
      ppid: 4100,
      uid: 501,
      user: 'dev',
      cpuPercent: 2.5,
      rssBytes: 412340 * 1024,
      elapsedSec: 3 * 3600 + 12 * 60 + 45,
      cpuTimeSec: 62.5,
      startedAt: 'Sat Dec 13 09:01:07 2026',
      command: 'node /Users/dev/code/shop-frontend/node_modules/.bin/next dev',
    });
    // Single-digit day is padded with two spaces by ps.
    expect(procs.get(6001)!.startedAt).toBe('Fri Dec 5 08:30:00 2026');
  });

  it('parses executable paths', () => {
    const comm = parsePsComm(fx('darwin/ps-comm.txt'));
    expect(comm.get(6001)).toBe('/Applications/Docker.app/Contents/MacOS/com.docker.backend');
  });
});

describe('ss (Linux)', () => {
  const { listeners, connections } = parseSs(fx('linux/ss.txt'));

  it('reads pid, process name and uid', () => {
    expect(listeners).toContainEqual({
      address: '0.0.0.0',
      port: 3000,
      family: 4,
      pid: 4123,
      processName: 'node',
      uid: 1000,
    });
    expect(listeners).toContainEqual({
      address: '::',
      port: 3000,
      family: 6,
      pid: 4123,
      processName: 'node',
      uid: 1000,
    });
  });

  it('keeps sockets whose owner is hidden, with a null pid', () => {
    expect(listeners).toContainEqual({ address: '127.0.0.53', port: 53, family: 4, pid: null, uid: 102 });
    expect(listeners).toContainEqual({ address: '::', port: 22, family: 6, pid: null });
  });

  it('lists every process sharing a socket (pre-fork servers)', () => {
    expect(listeners.filter((l) => l.port === 8000).map((l) => l.pid)).toEqual([7001, 7000]);
  });

  it('maps IPv4-mapped IPv6 to family 4', () => {
    expect(listeners.find((l) => l.port === 5173)?.family).toBe(4);
  });

  it('records established connections only', () => {
    expect(connections).toEqual([
      { localPort: 3000, remotePort: 51234, pid: 4123 },
      { localPort: 51234, remotePort: 3000, pid: 9000 },
    ]);
  });
});

describe('/proc (Linux fallback)', () => {
  it('decodes /proc/net/tcp', () => {
    const e = parseProcNetTcp(fx('linux/proc-net-tcp.txt'), 4);
    expect(e[0]).toMatchObject({
      address: '127.0.0.1',
      port: 3000,
      state: 'LISTEN',
      uid: 1000,
      inode: 99120,
    });
    expect(e[1]).toMatchObject({ address: '127.0.0.53', port: 53, uid: 102 });
    expect(e[2]).toMatchObject({ port: 3000, remotePort: 51234, state: 'ESTABLISHED' });
    expect(e[3]?.state).toBe('OTHER');
  });

  it('decodes /proc/net/tcp6', () => {
    const e = parseProcNetTcp(fx('linux/proc-net-tcp6.txt'), 6);
    expect(e.map((x) => [x.address, x.port])).toEqual([
      ['::', 22],
      ['::1', 5173],
      ['::ffff:127.0.0.1', 8000],
    ]);
  });

  it('attaches pids through socket inodes', () => {
    const e = parseProcNetTcp(fx('linux/proc-net-tcp.txt'), 4);
    const { listeners, connections } = procNetToSockets(e, new Map([[99120, 4123]]));
    expect(listeners).toEqual([
      { address: '127.0.0.1', port: 3000, family: 4, pid: 4123, uid: 1000 },
      { address: '127.0.0.53', port: 53, family: 4, pid: null, uid: 102 },
    ]);
    expect(connections).toEqual([{ localPort: 3000, remotePort: 51234, pid: null }]);
  });

  it('compresses IPv6 groups', () => {
    expect(compressIpv6(['fe80', '0', '0', '0', '1', '2', '3', '4'])).toBe('fe80::1:2:3:4');
    expect(compressIpv6(['1', '0', '2', '0', '3', '0', '4', '0'])).toBe('1:0:2:0:3:0:4:0');
  });

  it('parses stat with spaces and parentheses in the name', () => {
    expect(parseProcStat(fx('linux/proc-pid-stat.txt'))).toEqual({
      pid: 4123,
      comm: 'node (dev) server',
      state: 'S',
      ppid: 4100,
      cpuTicks: 4521 + 1203,
      startTicks: 1234567,
    });
    expect(parseProcStat('garbage')).toBeNull();
    expect(
      parseProcStat('77 (sleep) Z 4123 77 77 0 -1 4227084 0 0 0 0 0 0 0 0 20 0 1 0 9001 0 0')?.state,
    ).toBe('Z');
  });

  it('parses status, cmdline, passwd and boot time', () => {
    expect(parseProcStatus(fx('linux/proc-pid-status.txt'))).toEqual({ uid: 1000, rssBytes: 403348 * 1024 });
    const argv = parseCmdline(fx('linux/proc-pid-cmdline.bin'));
    expect(argv).toEqual([
      'node',
      '/home/dev/code/shop/node_modules/.bin/vite',
      '--port',
      '5173',
      '--host',
      'my host',
    ]);
    expect(formatArgv(argv)).toBe(
      'node /home/dev/code/shop/node_modules/.bin/vite --port 5173 --host "my host"',
    );
    expect(processTitle(argv)).toBeNull();
    expect(parsePasswd('root:x:0:0::/root:/bin/sh\ndev:x:1000:1000::/home/dev:/bin/bash\n').get(1000)).toBe(
      'dev',
    );
    expect(parseBootTime('cpu 1 2 3\nbtime 1765600000\nprocesses 9\n')).toBe(1765600000);
  });
});

describe('netstat and tasklist (Windows)', () => {
  it('finds listeners regardless of the localised state word', () => {
    const { listeners, connections } = parseNetstat(fx('win32/netstat.txt'));
    expect(listeners.map((l) => [l.address, l.port, l.pid])).toEqual([
      ['0.0.0.0', 135, 1032],
      ['0.0.0.0', 3000, 4321],
      ['::', 3000, 4321],
      ['::', 445, 4],
    ]);
    expect(connections).toEqual([
      { localPort: 3000, remotePort: 50123, pid: 4321 },
      { localPort: 50123, remotePort: 3000, pid: 8800 },
    ]);
  });

  it('parses tasklist CSV with localised thousands separators', () => {
    const t = parseTasklist(fx('win32/tasklist.csv'));
    expect(t.get(4321)).toMatchObject({ command: 'node.exe', rssBytes: 98765 * 1024 });
    expect(t.get(1032)?.rssBytes).toBe(12340 * 1024);
  });
});

describe('processes that renamed themselves (Linux /proc)', () => {
  it('drops the NUL padding and keeps the new name as the title', () => {
    // npm sets its title to "npm run dev"; Linux pads the rest of the old arguments with NULs.
    const npm = parseCmdline('npm run dev' + '\0'.repeat(48));
    expect(npm).toEqual(['npm run dev']);
    expect(processTitle(npm)).toBe('npm run dev');
    expect(processTitle(parseCmdline('next-server (v15.1.0)\0\0\0\0'))).toBe('next-server (v15.1.0)');
  });

  it('leaves ordinary arguments alone', () => {
    expect(parseCmdline('node\0server.js\0')).toEqual(['node', 'server.js']);
    expect(processTitle(['node', 'server.js'])).toBeNull();
    expect(processTitle(['next-server'])).toBeNull();
    expect(processTitle([])).toBeNull();
  });
});
