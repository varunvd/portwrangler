import type { RawConnection, RawListener } from '../types.js';
import { familyOf, splitHostPort } from './address.js';

/** `ss` arguments: no header, TCP, all states, numeric, with process and extended (uid) info. */
export const SS_ARGS = ['-H', '-tanpe'];

/**
 * Parses `ss -H -tanpe` output. Columns: State Recv-Q Send-Q Local Peer [extras...].
 * Process info looks like users:(("node",pid=4123,fd=19),("node",pid=4124,fd=19))
 * and is only present for sockets the current user may inspect.
 */
export function parseSs(text: string): { listeners: RawListener[]; connections: RawConnection[] } {
  const listeners: RawListener[] = [];
  const connections: RawConnection[] = [];
  const seen = new Set<string>();

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    // Some ss builds print a Netid column first when more than one protocol is listed.
    if (cols[0] === 'tcp') cols.shift();
    const [state, , , local, peer] = cols;
    if (!state || !local || !peer) continue;
    const extras = cols.slice(5).join(' ');
    const owners = [...extras.matchAll(/\("([^"]*)",pid=(\d+)/g)].map((m) => ({
      name: m[1],
      pid: Number(m[2]),
    }));
    const uidMatch = /\buid:(\d+)/.exec(extras);
    const uid = uidMatch ? Number(uidMatch[1]) : undefined;

    const l = splitHostPort(local);
    if (!l) continue;

    if (state === 'LISTEN') {
      const list = owners.length ? owners : [{ name: undefined, pid: null as number | null }];
      for (const o of list) {
        const family = familyOf(l.host);
        const key = `${o.pid}|${l.host}|${l.port}|${family}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const entry: RawListener = { address: l.host, port: l.port, family, pid: o.pid };
        if (o.name) entry.processName = o.name;
        if (uid !== undefined) entry.uid = uid;
        listeners.push(entry);
      }
    } else if (state === 'ESTAB') {
      const r = splitHostPort(peer);
      if (!r) continue;
      connections.push({ localPort: l.port, remotePort: r.port, pid: owners[0]?.pid ?? null });
    }
  }
  return { listeners, connections };
}
