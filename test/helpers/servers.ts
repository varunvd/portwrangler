import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface TestServer {
  child: ChildProcess;
  pid: number;
  port: number;
}

const SERVER_JS = `
const http = require('node:http');
const want = Number(process.env.PW_TEST_PORT || 0);
const srv = http.createServer((_q, r) => r.end('ok'));
srv.listen(want, '127.0.0.1', () => { process.stdout.write('PORT=' + srv.address().port + '\\n'); });
setInterval(() => {}, 1 << 30);
`;

/** Creates a throwaway project folder with a package.json. */
export function makeProject(name: string, extraFiles: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pw-${name}-`)));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '0.0.0', private: true }));
  writeFileSync(join(dir, 'server.cjs'), SERVER_JS);
  for (const [f, content] of Object.entries(extraFiles)) writeFileSync(join(dir, f), content);
  return dir;
}

/** Starts a tiny HTTP server on a random (or given) port inside `cwd` and waits until it listens. */
export function startServer(cwd: string, port = 0): Promise<TestServer> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.cjs'], {
      cwd,
      env: { ...process.env, PW_TEST_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let buf = '';
    const timer = setTimeout(() => reject(new Error('server did not start')), 10_000);
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString();
      const m = /PORT=(\d+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve({ child, pid: child.pid!, port: Number(m[1]) });
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early with ${code}`));
    });
  });
}

export async function stopAll(servers: TestServer[], dirs: string[] = []): Promise<void> {
  for (const s of servers) {
    if (s.child.exitCode === null && s.child.signalCode === null) s.child.kill('SIGKILL');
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
