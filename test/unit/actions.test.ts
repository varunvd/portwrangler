import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isLocalUrl } from '../../src/actions/open.js';
import { planRestart, resolveExecutable, shellQuote } from '../../src/actions/restart.js';
import { endpointFor, primaryEndpoint } from '../../src/actions/url.js';
import { cleanLogLine, followLogs } from '../../src/actions/logs.js';
import { bind, machine, proc, snapshot, svc } from '../helpers/fakes.js';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'pw-actions-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('endpoints', () => {
  const one = (name: string, port: number, extra = {}) =>
    svc({ id: 'x', name, ports: [bind(port)], ...extra });

  it('gives http URLs for web servers and https on TLS ports or flags', () => {
    expect(endpointFor(one('next dev', 3000), 3000)).toEqual({
      port: 3000,
      url: 'http://localhost:3000',
      web: true,
    });
    expect(endpointFor(one('caddy', 8443), 8443).url).toBe('https://localhost:8443');
    expect(endpointFor(one('vite --https', 5173), 5173).url).toBe('https://localhost:5173');
  });

  it('gives connection strings for databases and brokers', () => {
    expect(endpointFor(one('postgres -D /data', 5432), 5432)).toEqual({
      port: 5432,
      url: 'postgresql://localhost:5432',
      web: false,
    });
    expect(endpointFor(one('db (docker: postgres)', 15432), 15432).url).toBe('postgresql://localhost:15432');
    expect(endpointFor(one('redis-server *:6379', 6379), 6379).url).toBe('redis://localhost:6379');
    expect(endpointFor(one('mongod', 27017), 27017).url).toBe('mongodb://localhost:27017');
    expect(endpointFor(one('memcached', 11211), 11211)).toMatchObject({ url: 'localhost:11211', web: false });
    // A well-known port without a telling name.
    expect(endpointFor(one('some-proxy', 3306), 3306).url).toBe('mysql://localhost:3306');
  });

  it('uses the bound address when the port is not reachable on localhost', () => {
    const s = svc({
      id: 'x',
      name: 'node app',
      ports: [bind(4000, { addresses: ['192.168.1.20'], local: false })],
    });
    expect(endpointFor(s, 4000).url).toBe('http://192.168.1.20:4000');
  });

  it('prefers a localhost-reachable port as the primary endpoint', () => {
    const s = svc({
      id: 'x',
      name: 'node app',
      ports: [bind(4000, { addresses: ['192.168.1.20'], local: false }), bind(4001)],
    });
    expect(primaryEndpoint(s)?.url).toBe('http://localhost:4001');
    expect(primaryEndpoint(svc({ id: 'y', name: 'none' }))).toBeUndefined();
  });
});

describe('isLocalUrl', () => {
  it('only allows http(s) URLs on this machine', () => {
    for (const ok of [
      'http://localhost:3000',
      'https://localhost:8443/x',
      'http://127.0.0.1:80',
      'http://[::1]:5173',
      'http://app.localhost:3000',
    ])
      expect(isLocalUrl(ok), ok).toBe(true);
    for (const bad of [
      'http://example.com',
      'http://192.168.1.20:4000',
      'file:///etc/passwd',
      'postgresql://localhost:5432',
      'javascript:alert(1)',
      'not a url',
      'http://localhost.evil.com',
    ])
      expect(isLocalUrl(bad), bad).toBe(false);
  });
});

describe('restart planning', () => {
  const bin = join(tmp, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const tool of ['npm', 'node']) {
    writeFileSync(join(bin, tool), '#!/bin/sh\n');
    chmodSync(join(bin, tool), 0o755);
  }
  const PATH = process.env.PATH;
  const withPath = async <T>(fn: () => Promise<T>) => {
    process.env.PATH = bin;
    try {
      return await fn();
    } finally {
      process.env.PATH = PATH;
    }
  };

  it('restarts containers with docker restart', async () => {
    const { services, snap } = machine();
    const res = await planRestart(
      services.find((s) => s.kind === 'container')!,
      snap,
      services,
    );
    expect(res.ok && res.plan.argv).toEqual(['docker', 'restart', 'abc123def4567890']);
  });

  it('refuses supervised services and says how to restart them', async () => {
    const { services, snap } = machine();
    const res = await planRestart(
      services.find((s) => s.id === 'pid:6000')!,
      snap,
      services,
    );
    expect(res).toMatchObject({ ok: false, hint: 'Restart it with: brew services restart redis' });
  });

  it('refuses read-only processes', async () => {
    const { services, snap } = machine();
    const res = await planRestart(
      services.find((s) => s.id === 'pid:22')!,
      snap,
      services,
      { platform: 'darwin' },
    );
    expect(res.ok).toBe(false);
  });

  it('re-runs the launcher command in its folder and says so', async () => {
    const { services, snap } = machine();
    const next = services.find((s) => s.id === 'pid:4100')!;
    const res = await withPath(() => planRestart(next, snap, services, { platform: 'darwin' }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.plan).toMatchObject({
      argv: ['npm', 'run', 'dev'],
      cwd: '/projects/shop',
      commandText: 'npm run dev',
      source: 'captured',
      port: 3000,
      logName: 'shop-frontend-3000',
    });
    expect(res.plan.env).toBeUndefined();
    expect(res.plan.details.join('\n')).toContain('macOS does not show the original ones');
    expect(res.plan.stop?.rootPid).toBe(4000);
  });

  it('uses the original environment on Linux', async () => {
    const { services, snap } = machine();
    const next = services.find((s) => s.id === 'pid:4100')!;
    const res = await withPath(() =>
      planRestart(next, { ...snap, platform: 'linux' }, services, {
        platform: 'linux',
        readEnviron: async (pid) => (pid === 4000 ? { PATH: bin, PORT: '3000' } : null),
      }),
    );
    expect(res.ok && res.plan.env).toEqual({ PATH: bin, PORT: '3000' });
  });

  it('refuses when the process renamed itself or its program cannot be found', async () => {
    const { services, snap } = machine();
    const next = services.find((s) => s.id === 'pid:4100')!;
    const withRoot = (command: string) =>
      snapshot([...snap.processes.values()].map((p) => (p.pid === 4000 ? { ...p, command } : p)));
    const renamed = await planRestart(next, withRoot('next-server (v16.5.1)'), services, {
      platform: 'darwin',
    });
    expect(!renamed.ok && renamed.reason).toMatch(/renamed itself/);
    const gone = await planRestart(next, withRoot('/nowhere/devserver --port 3000'), services, {
      platform: 'darwin',
    });
    expect(!gone.ok && gone.reason).toMatch(/cannot be found/);
  });

  it('refuses when the folder it ran in is unknown', async () => {
    const snap = snapshot([proc(70, 1, 'node server.js')]);
    const s = svc({ id: 'pid:70', name: 'node server.js', pid: 70, pids: [70], ports: [bind(7000)] });
    const res = await planRestart(s, snap, [s], { platform: 'darwin' });
    expect(!res.ok && res.reason).toMatch(/folder/);
  });

  it('quotes arguments for display', () => {
    expect(shellQuote(['npm', 'run', 'dev'])).toBe('npm run dev');
    expect(shellQuote(['node', 'my server.js', "it's"])).toBe(`node 'my server.js' 'it'\\''s'`);
  });

  it('resolves programs on PATH or relative to the folder', () => {
    expect(resolveExecutable('npm', '/', bin)).toBe(join(bin, 'npm'));
    expect(resolveExecutable('./bin/node', tmp, '')).toBe(join(bin, 'node'));
    expect(resolveExecutable('nope', '/', bin)).toBeNull();
    expect(resolveExecutable('', '/', bin)).toBeNull();
  });
});

describe('logs', () => {
  it('cleans log lines: keeps colours, drops cursor movement and handles carriage returns', () => {
    expect(cleanLogLine('\x1b[32mready\x1b[39m in 300ms')).toBe('\x1b[32mready\x1b[39m in 300ms');
    expect(cleanLogLine('\x1b[2K\x1b[1Gbuilding 10%\rbuilding 100%')).toBe('building 100%');
    expect(cleanLogLine('a\x07b\x00c')).toBe('abc');
    expect(cleanLogLine('\x1b]0;title\x07text')).toBe('text');
  });

  it('follows a log file: the recent part first, then new output', async () => {
    const file = join(tmp, 'app.log');
    writeFileSync(file, 'one\ntwo\n');
    const chunks: string[] = [];
    const f = followLogs({ kind: 'file', path: file, name: 'app' }, (t) => chunks.push(t));
    expect(chunks.join('')).toBe('one\ntwo\n');
    writeFileSync(file, 'one\ntwo\nthree\n');
    await new Promise((r) => setTimeout(r, 700));
    f.stop();
    expect(chunks.join('')).toBe('one\ntwo\nthree\n');
  });

  it('reports a missing log file', () => {
    let ended = '';
    followLogs(
      { kind: 'file', path: join(tmp, 'missing.log'), name: 'x' },
      () => {},
      (m) => (ended = m),
    ).stop();
    expect(ended).toMatch(/Could not read/);
  });
});
