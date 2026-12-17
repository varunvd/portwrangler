import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseProcStat } from './procfs.js';

/**
 * True while `pid` exists and has not exited. A process that exited but was not
 * yet reaped by its parent (a zombie) counts as gone: it holds no ports or
 * memory, and when its parent never reaps it (a container whose init does not,
 * or a script that started it and is busy) it would otherwise look alive forever.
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
  } else if (platform === 'darwin') {
    try {
      const stat = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (stat.startsWith('Z')) return false;
    } catch (err) {
      // ps exits with 1 when there is no such process. If ps itself failed, trust kill(0).
      if ((err as { status?: number }).status === 1) return false;
    }
  }
  return true;
}
