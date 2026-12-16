import { browserHost } from '../discovery/address.js';
import type { Service } from '../services.js';

export interface Endpoint {
  port: number;
  /** What `c` copies: a web URL or a connection string such as postgresql://localhost:5432. */
  url: string;
  /** True when it makes sense to open it in a browser. */
  web: boolean;
}

/** Services that speak something other than HTTP, by name and default port. */
const NON_WEB: { re: RegExp; ports: number[]; scheme: string }[] = [
  {
    re: /postgres|postgis|timescale|cockroach|supabase\/postgres/,
    ports: [5432, 26257],
    scheme: 'postgresql',
  },
  { re: /mysql|mariadb/, ports: [3306], scheme: 'mysql' },
  { re: /redis|valkey|keydb|dragonfly/, ports: [6379], scheme: 'redis' },
  { re: /mongo/, ports: [27017], scheme: 'mongodb' },
  { re: /rabbitmq/, ports: [5672], scheme: 'amqp' },
  { re: /nats/, ports: [4222], scheme: 'nats' },
  { re: /memcache/, ports: [11211], scheme: '' },
  { re: /kafka|redpanda/, ports: [9092], scheme: '' },
];

/** Well-known non-HTTP ports, used when the name does not tell. */
const NON_WEB_PORTS: Record<number, string> = {
  22: 'ssh',
  3306: 'mysql',
  5432: 'postgresql',
  5672: 'amqp',
  6379: 'redis',
  9092: '',
  11211: '',
  27017: 'mongodb',
};

function hint(s: Service): string {
  return [s.name, s.command ?? '', s.container?.image ?? ''].join(' ').toLowerCase();
}

/** How to reach one port of a service. */
export function endpointFor(s: Service, port: number): Endpoint {
  const binding = s.ports.find((p) => p.port === port);
  const host = !binding || binding.local ? browserHost(binding?.addresses[0] ?? '*') : binding.addresses[0]!;
  const h = hint(s);
  const known = NON_WEB.find((k) => k.re.test(h) && (k.ports.includes(port) || s.ports.length === 1));
  const scheme = known ? known.scheme : NON_WEB_PORTS[port];
  if (scheme !== undefined) {
    return { port, url: scheme ? `${scheme}://${host}:${port}` : `${host}:${port}`, web: false };
  }
  const https = port === 443 || port === 8443 || /--https\b|--experimental-https|\bhttps\b/.test(h);
  return { port, url: `${https ? 'https' : 'http'}://${host}:${port}`, web: true };
}

/** The endpoint `o` and `c` act on: the first port reachable from this machine. */
export function primaryEndpoint(s: Service): Endpoint | undefined {
  const p = s.ports.find((b) => b.local) ?? s.ports[0];
  return p ? endpointFor(s, p.port) : undefined;
}
