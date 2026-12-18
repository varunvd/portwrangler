import { spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export interface TestServer {
  /** The process we spawned (may be a launcher that started the server). */
  child: ChildProcess;
  /** The process that actually listens. */
  pid: number;
  port: number;
}

const SERVER_JS = `
const http = require('node:http');
const want = Number(process.env.PW_TEST_PORT || 0);
const srv = http.createServer((_q, r) => r.end('ok'));
srv.listen(want, '127.0.0.1', () => {
  process.stdout.write('PORT=' + srv.address().port + ' PID=' + process.pid + '\\n');
});
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1 << 30);
`;

/** A stand-in for nodemon: runs its arguments through "sh -c", like npm scripts do. */
const FAKE_NODEMON = `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const child = spawn('sh', ['-c', process.argv.slice(2).join(' ')], { stdio: 'inherit' });
process.on('SIGTERM', () => { child.kill('SIGTERM'); process.exit(0); });
child.on('exit', (code) => process.exit(code ?? 0));
`;

function write(base: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const p = join(base, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
}

export interface ProjectOptions {
  /** Contents of package.json, pyproject.toml, ... Omit for a folder that is no project. */
  manifest?: Record<string, string>;
  branch?: string;
  extraFiles?: Record<string, string>;
}

/** Creates a throwaway project folder (with server.cjs and a fake nodemon). */
export function makeProject(name: string, opts: ProjectOptions = {}): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pw-${name}-`)));
  write(dir, {
    'server.cjs': SERVER_JS,
    'node_modules/.bin/nodemon': FAKE_NODEMON,
    ...(opts.manifest ?? { 'package.json': JSON.stringify({ name, version: '0.0.0', private: true }) }),
    ...(opts.branch ? { '.git/HEAD': `ref: refs/heads/${opts.branch}\n` } : {}),
    ...(opts.extraFiles ?? {}),
  });
  chmodSync(join(dir, 'node_modules/.bin/nodemon'), 0o755);
  return dir;
}

function waitForPort(child: ChildProcess): Promise<{ port: number; pid: number }> {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('server did not start')), 10_000);
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString();
      const m = /PORT=(\d+) PID=(\d+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve({ port: Number(m[1]), pid: Number(m[2]) });
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early with ${code}`));
    });
  });
}

/** Starts a tiny HTTP server on a random (or given) port inside `cwd`. */
export async function startServer(cwd: string, port = 0): Promise<TestServer> {
  const child = spawn(process.execPath, ['server.cjs'], {
    cwd,
    env: { ...process.env, PW_TEST_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const r = await waitForPort(child);
  return { child, ...r };
}

/**
 * Starts the server through a shell that exits right away, so the server is orphaned and handed
 * to init (or the nearest subreaper): what happens to a server a CI job or a closed terminal
 * leaves running. The caller must kill it.
 */
export async function startOrphanServer(cwd: string): Promise<{ port: number; pid: number }> {
  const sh = spawn('sh', ['-c', `'${process.execPath}' server.cjs > orphan.out 2>&1 &`], {
    cwd,
    env: { ...process.env, PW_TEST_PORT: '0' },
    stdio: 'ignore',
    detached: true,
  });
  await new Promise((resolve) => sh.on('exit', resolve));
  for (let i = 0; i < 100; i++) {
    const m = /PORT=(\d+) PID=(\d+)/.exec(
      existsSync(join(cwd, 'orphan.out')) ? readFileSync(join(cwd, 'orphan.out'), 'utf8') : '',
    );
    if (m) return { port: Number(m[1]), pid: Number(m[2]) };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the orphaned server did not start');
}

/** Starts the server through the fake nodemon, so its parents are: nodemon -> sh -c -> node. */
export async function startServerViaLauncher(cwd: string): Promise<TestServer> {
  const child = spawn(
    process.execPath,
    [join(cwd, 'node_modules/.bin/nodemon'), `'${process.execPath}'`, 'server.cjs'],
    { cwd, env: { ...process.env, PW_TEST_PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const r = await waitForPort(child);
  return { child, ...r };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function stopAll(servers: TestServer[], dirs: string[] = []): Promise<void> {
  for (const s of servers) {
    for (const pid of [s.pid, s.child.pid]) {
      if (pid && alive(pid)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }
    }
  }
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

export function waitForExit(child: ChildProcess, ms = 5000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('process did not exit')), ms);
    child.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

/** A port that was free a moment ago. */
export async function freePort(): Promise<number> {
  const net = await import('node:net');
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}
