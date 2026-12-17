import type { ProcessInfo, RawConnection, RawListener } from '../types.js';
import { familyOf, splitHostPort } from './address.js';

/**
 * Parses `netstat -ano`. State names are localised on non-English Windows, so a
 * TCP row counts as listening when its foreign address has port 0, and as
 * established when the foreign port is non-zero and the state is not a
 * closing/waiting state we can recognise.
 */
export function parseNetstat(text: string): { listeners: RawListener[]; connections: RawConnection[] } {
  const listeners: RawListener[] = [];
  const connections: RawConnection[] = [];
  const seen = new Set<string>();
  for (const raw of text.split('\n')) {
    const cols = raw.trim().split(/\s+/);
    if (cols[0]?.toUpperCase() !== 'TCP' || cols.length < 5) continue;
    const local = splitHostPort(cols[1] ?? '');
    const foreign = splitHostPort(cols[2] ?? '');
    const pid = Number(cols[cols.length - 1]);
    const state = cols.length >= 5 ? cols[3]!.toUpperCase() : '';
    if (!local || !foreign || Number.isNaN(pid)) continue;
    if (foreign.port === 0) {
      const family = familyOf(local.host);
      const key = `${pid}|${local.host}|${local.port}|${family}`;
      if (seen.has(key)) continue;
      seen.add(key);
      listeners.push({ address: local.host, port: local.port, family, pid: pid || null });
    } else if (!/WAIT|CLOSE|SYN|FIN|LAST/.test(state)) {
      connections.push({ localPort: local.port, remotePort: foreign.port, pid: pid || null });
    }
  }
  return { listeners, connections };
}

/** Parses `tasklist /FO CSV /NH`: "Image","PID","Session","Session#","Mem Usage". */
export function parseTasklist(text: string): Map<number, ProcessInfo> {
  const out = new Map<number, ProcessInfo>();
  for (const raw of text.split('\n')) {
    const cells = [...raw.matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? '');
    if (cells.length < 5) continue;
    const pid = Number(cells[1]);
    if (Number.isNaN(pid)) continue;
    const memKb = Number((cells[4] ?? '').replace(/\D/g, '')) || 0;
    const session = Number(cells[3]);
    out.set(pid, {
      pid,
      ppid: 0,
      uid: -1,
      user: '',
      cpuPercent: 0,
      rssBytes: memKb * 1024,
      elapsedSec: 0,
      cpuTimeSec: 0,
      startedAt: '',
      command: cells[0] ?? '',
      ...(Number.isInteger(session) ? { session } : {}),
    });
  }
  return out;
}
