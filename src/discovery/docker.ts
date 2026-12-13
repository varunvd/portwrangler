import { ToolMissingError, run } from '../exec.js';
import type { ContainerInfo, ContainerPort, DockerStatus } from '../types.js';

/**
 * Splits the comma-separated Labels string from `docker ps --format '{{json .}}'`.
 * Values can contain commas (compose's config_files lists several files), so a
 * piece without "=" belongs to the previous value.
 */
export function parseDockerLabels(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  let lastKey: string | null = null;
  for (const piece of s.split(',')) {
    const eq = piece.indexOf('=');
    if (eq > 0) {
      lastKey = piece.slice(0, eq);
      out[lastKey] = piece.slice(eq + 1);
    } else if (lastKey !== null) {
      out[lastKey] += `,${piece}`;
    }
  }
  return out;
}

/** Parses the Ports column, e.g. "0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 6379/tcp". */
export function parseDockerPorts(s: string): ContainerPort[] {
  const out: ContainerPort[] = [];
  for (const raw of s.split(',')) {
    const item = raw.trim();
    const m = /^(.*):(\d+)(?:-(\d+))?->(\d+)(?:-(\d+))?\/(tcp|udp|sctp)$/.exec(item);
    if (!m) continue; // unpublished ports such as "6379/tcp"
    let host = m[1]!;
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
    if (host === '' || host === '::') host = '::';
    const hStart = Number(m[2]);
    const hEnd = m[3] ? Number(m[3]) : hStart;
    const cStart = Number(m[4]);
    if (m[6] === 'sctp') continue;
    for (let i = 0; i <= hEnd - hStart; i++) {
      out.push({
        hostAddress: host,
        hostPort: hStart + i,
        containerPort: cStart + i,
        protocol: m[6] as 'tcp' | 'udp',
      });
    }
  }
  return out;
}

/** Approximate uptime from status text such as "Up 3 hours (healthy)" or "Up About a minute". */
export function parseDockerUptime(status: string): number | undefined {
  const m = /^Up\s+(.*?)(?:\s+\(.*\))?$/.exec(status.trim());
  if (!m) return undefined;
  const t = m[1]!.toLowerCase();
  if (t.startsWith('less than a second')) return 0;
  if (t === 'about a minute') return 60;
  if (t === 'about an hour') return 3600;
  const n = /^(\d+)\s+(second|minute|hour|day|week|month|year)s?$/.exec(t);
  if (!n) return undefined;
  const unit = {
    second: 1,
    minute: 60,
    hour: 3600,
    day: 86400,
    week: 604800,
    month: 2592000,
    year: 31536000,
  }[n[2] as 'second'];
  return Number(n[1]) * unit;
}

/** Parses `docker ps --no-trunc --format '{{json .}}'` (one JSON object per line). */
export function parseDockerPs(text: string): ContainerInfo[] {
  const out: ContainerInfo[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let row: Record<string, string>;
    try {
      row = JSON.parse(line) as Record<string, string>;
    } catch {
      continue;
    }
    const labels = parseDockerLabels(row.Labels ?? '');
    const c: ContainerInfo = {
      id: row.ID ?? '',
      name: (row.Names ?? '').split(',')[0] ?? '',
      image: row.Image ?? '',
      state: row.State ?? '',
      status: row.Status ?? '',
      ports: parseDockerPorts(row.Ports ?? ''),
      labels,
    };
    const up = parseDockerUptime(c.status);
    if (up !== undefined) c.uptimeSec = up;
    if (labels['com.docker.compose.project']) c.composeProject = labels['com.docker.compose.project'];
    if (labels['com.docker.compose.service']) c.composeService = labels['com.docker.compose.service'];
    if (labels['com.docker.compose.project.working_dir']) {
      c.composeWorkingDir = labels['com.docker.compose.project.working_dir'];
    }
    out.push(c);
  }
  return out;
}

/**
 * Lists running containers. Docker is optional: when the CLI is missing or the
 * daemon is not running we report that and carry on without containers.
 */
export async function listContainers(
  timeoutMs = 1000,
): Promise<{ status: DockerStatus; containers: ContainerInfo[]; message?: string }> {
  if (process.env.PORTWRANGLER_NO_DOCKER) return { status: 'missing', containers: [] };
  try {
    const res = await run('docker', ['ps', '--no-trunc', '--format', '{{json .}}'], { timeoutMs });
    return { status: 'ok', containers: parseDockerPs(res.stdout) };
  } catch (err) {
    if (err instanceof ToolMissingError) return { status: 'missing', containers: [] };
    const msg = err instanceof Error ? err.message : String(err);
    if (/timed out/.test(msg)) {
      return {
        status: 'timeout',
        containers: [],
        message: `Docker did not answer within ${timeoutMs} ms, so containers are not shown.`,
      };
    }
    if (/Cannot connect|daemon|docker.sock|Is the docker daemon running/i.test(msg)) {
      return { status: 'not-running', containers: [] };
    }
    return { status: 'error', containers: [], message: `Docker: ${msg.split('\n')[0]}` };
  }
}
