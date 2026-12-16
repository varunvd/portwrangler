import { run } from '../exec.js';
import type { RawListener } from '../types.js';
import { parseLsofSockets } from './lsof.js';
import { parseNetstat } from './windows.js';

/** Listening sockets on one port. Cheaper than a full snapshot; used while waiting for a port to free up. */
export async function listenersOnPort(
  port: number,
  platform: NodeJS.Platform = process.platform,
): Promise<RawListener[]> {
  switch (platform) {
    case 'darwin': {
      const res = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-F', 'pcuRtnPT'], {
        okCodes: [1],
      });
      return parseLsofSockets(res.stdout).listeners.filter((l) => l.port === port);
    }
    case 'linux': {
      const { linuxSockets } = await import('./linux.js');
      const { listeners } = await linuxSockets([]);
      return listeners.filter((l) => l.port === port);
    }
    case 'win32': {
      const res = await run('netstat', ['-ano']);
      return parseNetstat(res.stdout).listeners.filter((l) => l.port === port);
    }
    default:
      return [];
  }
}

/** Waits until nothing listens on `port` (true) or the timeout passes (false). */
export async function waitForPortFree(port: number, timeoutMs = 10_000, intervalMs = 200): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await listenersOnPort(port)).length === 0) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** Waits until something listens on `port`; returns its listeners, or [] on timeout. */
export async function waitForPortListening(
  port: number,
  timeoutMs = 15_000,
  intervalMs = 250,
): Promise<RawListener[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const l = await listenersOnPort(port);
    if (l.length) return l;
    if (Date.now() >= deadline) return [];
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
