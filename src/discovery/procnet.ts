import type { RawConnection, RawListener } from '../types.js';

export interface ProcNetEntry {
  address: string;
  port: number;
  remotePort: number;
  family: 4 | 6;
  state: 'LISTEN' | 'ESTABLISHED' | 'OTHER';
  uid: number;
  inode: number;
}

function hexToIpv4(hex: string): string {
  // /proc stores the address as a little-endian 32-bit word.
  const bytes = hex.match(/../g)?.map((b) => parseInt(b, 16)) ?? [];
  return bytes.reverse().join('.');
}

function hexToIpv6(hex: string): string {
  // Four little-endian 32-bit words.
  const words = hex.match(/.{8}/g) ?? [];
  const bytes: number[] = [];
  for (const w of words) {
    const b = w.match(/../g)?.map((x) => parseInt(x, 16)) ?? [];
    bytes.push(...b.reverse());
  }
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return `::ffff:${bytes.slice(12).join('.')}`;
  }
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push((((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0)).toString(16));
  return compressIpv6(groups);
}

/** RFC 5952 style: the longest run (2+) of zero groups becomes "::". */
export function compressIpv6(groups: string[]): string {
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < groups.length;) {
    if (groups[i] !== '0') {
      i++;
      continue;
    }
    let j = i;
    while (j < groups.length && groups[j] === '0') j++;
    if (j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  if (bestLen < 2) return groups.join(':');
  const head = groups.slice(0, bestStart).join(':');
  const tail = groups.slice(bestStart + bestLen).join(':');
  return `${head}::${tail}`;
}

/** Parses /proc/net/tcp or /proc/net/tcp6. */
export function parseProcNetTcp(text: string, family: 4 | 6): ProcNetEntry[] {
  const out: ProcNetEntry[] = [];
  for (const raw of text.split('\n').slice(1)) {
    const cols = raw.trim().split(/\s+/);
    if (cols.length < 10) continue;
    const [, local, remote, st, , , , uid, , inode] = cols;
    if (!local || !remote || !st) continue;
    const [lhex, lport] = local.split(':');
    const [, rport] = remote.split(':');
    if (!lhex || !lport) continue;
    const state = st === '0A' ? 'LISTEN' : st === '01' ? 'ESTABLISHED' : 'OTHER';
    out.push({
      address: family === 4 ? hexToIpv4(lhex) : hexToIpv6(lhex),
      port: parseInt(lport, 16),
      remotePort: parseInt(rport ?? '0', 16),
      family,
      state,
      uid: Number(uid),
      inode: Number(inode),
    });
  }
  return out;
}

/** Combines /proc/net entries with an inode -> pid map built from /proc/<pid>/fd. */
export function procNetToSockets(
  entries: ProcNetEntry[],
  inodeToPid: Map<number, number>,
): { listeners: RawListener[]; connections: RawConnection[] } {
  const listeners: RawListener[] = [];
  const connections: RawConnection[] = [];
  for (const e of entries) {
    const pid = inodeToPid.get(e.inode) ?? null;
    if (e.state === 'LISTEN') {
      listeners.push({ address: e.address, port: e.port, family: e.family, pid, uid: e.uid });
    } else if (e.state === 'ESTABLISHED') {
      connections.push({ localPort: e.port, remotePort: e.remotePort, pid });
    }
  }
  return { listeners, connections };
}
