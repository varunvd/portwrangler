/**
 * Splits "host:port" as printed by lsof, ss and netstat, including IPv6 forms
 * such as "[::1]:3000", "[::]:5173" and "*:8080". Returns null if there is no
 * numeric port.
 */
export function splitHostPort(s: string): { host: string; port: number } | null {
  const idx = s.lastIndexOf(':');
  if (idx < 0) return null;
  let host = s.slice(0, idx);
  const portStr = s.slice(idx + 1);
  if (!/^\d+$/.test(portStr)) return null;
  const port = Number(portStr);
  if (port < 0 || port > 65535) return null;
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  // Linux ss prints interface-scoped addresses like "127.0.0.53%lo".
  const pct = host.indexOf('%');
  if (pct >= 0) host = host.slice(0, pct);
  return { host, port };
}

export function familyOf(host: string): 4 | 6 {
  if (host.startsWith('::ffff:')) return 4;
  return host.includes(':') ? 6 : 4;
}

/** True when the listener accepts connections from localhost. */
export function isLocalReachable(host: string): boolean {
  return (
    host === '*' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '' ||
    host.startsWith('127.') ||
    host === '::1' ||
    host === '::ffff:127.0.0.1' ||
    host === 'localhost'
  );
}

/**
 * Address a browser should use to reach a listener bound to `host`. "localhost"
 * also covers servers bound only to ::1, as dev servers print it and browsers
 * try both IPv6 and IPv4 for it.
 */
export function browserHost(host: string): string {
  if (host.startsWith('127.') && host !== '127.0.0.1') return host;
  return 'localhost';
}
