import type { ProcessInfo } from '../types.js';

/** Columns for `ps`. lstart is always five words; args must stay last because it contains spaces. */
export const PS_COLUMNS = 'pid=,ppid=,uid=,user=,pcpu=,rss=,etime=,time=,lstart=,args=';

/**
 * Converts ps durations to seconds. Handles etime ("[[dd-]hh:]mm:ss"),
 * Linux time ("[dd-]hh:mm:ss") and macOS time ("mm:ss.xx", minutes may exceed 59).
 */
export function parseDuration(s: string): number {
  let days = 0;
  let rest = s.trim();
  const dash = rest.indexOf('-');
  if (dash >= 0) {
    days = Number(rest.slice(0, dash));
    rest = rest.slice(dash + 1);
  }
  const parts = rest.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  const secs = parts.reduce((acc, n) => acc * 60 + n, 0);
  return days * 86400 + secs;
}

/** Parses `ps -o ${PS_COLUMNS}` output. */
export function parsePs(text: string): Map<number, ProcessInfo> {
  const out = new Map<number, ProcessInfo>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m =
      /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(
        line,
      );
    if (!m) continue;
    const pid = Number(m[1]);
    out.set(pid, {
      pid,
      ppid: Number(m[2]),
      uid: Number(m[3]),
      user: m[4]!,
      cpuPercent: Number(m[5]),
      rssBytes: Number(m[6]) * 1024,
      elapsedSec: parseDuration(m[7]!),
      cpuTimeSec: parseDuration(m[8]!),
      startedAt: m[9]!.replace(/\s+/g, ' '),
      command: m[10]!.trim(),
    });
  }
  return out;
}

/** Parses `ps -o pid=,comm=` (macOS prints the full executable path in comm). */
export function parsePsComm(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const raw of text.split('\n')) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(raw);
    if (m) out.set(Number(m[1]), m[2]!);
  }
  return out;
}
