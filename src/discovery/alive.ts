import { readFileSync } from 'node:fs';
import { parseProcStat } from './procfs.js';

/**
 * True while `pid` exists and has not exited. A process that exited but was not
 * yet reaped by its parent (a zombie) counts as gone: it holds no ports or
 * memory, and in a container whose init never reaps it would otherwise look
 * alive forever.
 */
export function isRunning(pid: number, platform: NodeJS.Platform = process.platform): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) {
    // EPERM: it exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
  if (platform === 'linux') {
    try {
      const stat = parseProcStat(readFileSync(`/proc/${pid}/stat`, 'utf8'));
      if (stat && (stat.state === 'Z' || stat.state === 'X')) return false;
    } catch {
      return false; // exited between the two checks
    }
  }
  return true;
}
