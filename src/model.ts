import { isLocalReachable } from './discovery/address.js';
import type { ProcessInfo, RawListener, Snapshot } from './types.js';

export interface PortBinding {
  port: number;
  /** Every address this port is bound on (IPv4 and IPv6 sockets are merged). */
  addresses: string[];
  /** True when http://localhost:<port> reaches it. */
  local: boolean;
  /** Established connections currently open on this port. */
  activeConnections: number;
}

/** One process (or one hidden owner) with all the ports it listens on. */
export interface ProcessEntry {
  /** null when the OS hides the owner (another user's or a system process). */
  pid: number | null;
  name: string;
  ports: PortBinding[];
  process?: ProcessInfo;
  /** Socket owner uid when known without the process (Linux). */
  socketUid?: number;
}

export function shortName(p: ProcessInfo | undefined, fallback?: string): string {
  if (fallback) return fallback;
  if (!p) return 'unknown';
  const src = p.exe ?? p.command.split(' ')[0] ?? '';
  const base = src.split(/[\\/]/).pop() ?? src;
  return base || 'unknown';
}

/** Groups raw listeners by owning process and merges duplicate IPv4/IPv6 sockets per port. */
export function buildProcessEntries(snapshot: Snapshot): ProcessEntry[] {
  const active = new Map<string, number>();
  for (const c of snapshot.connections) {
    const key = `${c.pid}|${c.localPort}`;
    active.set(key, (active.get(key) ?? 0) + 1);
  }

  const byOwner = new Map<string, { pid: number | null; listeners: RawListener[] }>();
  for (const l of snapshot.listeners) {
    // Hidden owners are grouped per port so unrelated system sockets stay separate.
    const key = l.pid === null ? `hidden:${l.port}` : `pid:${l.pid}`;
    let g = byOwner.get(key);
    if (!g) byOwner.set(key, (g = { pid: l.pid, listeners: [] }));
    g.listeners.push(l);
  }

  const entries: ProcessEntry[] = [];
  for (const { pid, listeners } of byOwner.values()) {
    const ports = new Map<number, PortBinding>();
    for (const l of listeners) {
      let b = ports.get(l.port);
      if (!b) {
        b = {
          port: l.port,
          addresses: [],
          local: false,
          activeConnections: active.get(`${pid}|${l.port}`) ?? 0,
        };
        ports.set(l.port, b);
      }
      if (!b.addresses.includes(l.address)) b.addresses.push(l.address);
      b.local ||= isLocalReachable(l.address);
    }
    const proc = pid !== null ? snapshot.processes.get(pid) : undefined;
    const entry: ProcessEntry = {
      pid,
      name: shortName(proc, listeners.find((l) => l.processName)?.processName),
      ports: [...ports.values()].sort((a, b) => a.port - b.port),
    };
    if (proc) entry.process = proc;
    const uid = listeners.find((l) => l.uid !== undefined)?.uid;
    if (uid !== undefined) entry.socketUid = uid;
    entries.push(entry);
  }
  return entries.sort((a, b) => (a.ports[0]?.port ?? 0) - (b.ports[0]?.port ?? 0));
}
