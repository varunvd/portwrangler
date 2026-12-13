import type { RawConnection, RawListener } from '../types.js';
import { familyOf, splitHostPort } from './address.js';

/** Arguments for one lsof call that lists TCP listeners and established connections. */
export const LSOF_SOCKET_ARGS = ['-nP', '-iTCP', '-sTCP:LISTEN,ESTABLISHED', '-F', 'pcuRtnPT'];

export interface LsofSockets {
  listeners: RawListener[];
  connections: RawConnection[];
}

/**
 * Parses `lsof -F pcuRtnPT` output. Each line starts with a one-letter field id:
 * p (pid) starts a process set; f starts a file set inside it; t is the socket
 * type (IPv4/IPv6); n is the name ("host:port" or "a:b->c:d"); T lines carry
 * TCP info such as "TST=LISTEN".
 */
export function parseLsofSockets(text: string): LsofSockets {
  const listeners: RawListener[] = [];
  const connections: RawConnection[] = [];
  const seen = new Set<string>();

  let pid: number | null = null;
  let command: string | undefined;
  let file: { type?: string; name?: string; state?: string } | null = null;

  const flush = () => {
    if (!file || !file.name) return;
    const { name, state, type } = file;
    if (name.includes('->')) {
      if (state && state !== 'ESTABLISHED') return;
      const [local, remote] = name.split('->');
      const l = splitHostPort(local ?? '');
      const r = splitHostPort(remote ?? '');
      if (l && r) connections.push({ localPort: l.port, remotePort: r.port, pid });
      return;
    }
    if (state && state !== 'LISTEN') return;
    const hp = splitHostPort(name);
    if (!hp) return;
    const family: 4 | 6 = type === 'IPv6' ? 6 : type === 'IPv4' ? 4 : familyOf(hp.host);
    const key = `${pid}|${hp.host}|${hp.port}|${family}`;
    if (seen.has(key)) return;
    seen.add(key);
    listeners.push({ address: hp.host, port: hp.port, family, pid, processName: command });
  };

  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line) continue;
    const id = line[0];
    const value = line.slice(1);
    switch (id) {
      case 'p':
        flush();
        file = null;
        pid = Number(value);
        command = undefined;
        break;
      case 'c':
        command = value;
        break;
      case 'f':
        flush();
        file = {};
        break;
      case 't':
        if (file) file.type = value;
        break;
      case 'n':
        if (file) file.name = value;
        break;
      case 'T':
        if (file && value.startsWith('ST=')) file.state = value.slice(3);
        break;
      default:
        break;
    }
  }
  flush();
  return { listeners, connections };
}

/** Parses `lsof -a -d cwd -Fn -p <pids>` into pid -> cwd. */
export function parseLsofCwd(text: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid: number | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== null && !out.has(pid)) out.set(pid, line.slice(1));
  }
  return out;
}
