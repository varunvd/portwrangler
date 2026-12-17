import type { ProcessInfo, Snapshot } from '../types.js';
import { listContainers } from './docker.js';
import type { PlatformSnapshot } from './table.js';

export interface SnapshotOptions {
  platform?: NodeJS.Platform;
  /** Skip Docker entirely (faster when you only care about local processes). */
  docker?: boolean;
  dockerTimeoutMs?: number;
}

async function platformSnapshot(platform: NodeJS.Platform): Promise<PlatformSnapshot> {
  switch (platform) {
    case 'darwin':
      return (await import('./darwin.js')).snapshotDarwin();
    case 'linux':
      return (await import('./linux.js')).snapshotLinux();
    case 'win32':
      return (await import('./win32.js')).snapshotWin32();
    default:
      throw new Error(`PortWrangler does not support ${platform} yet (macOS and Linux are supported).`);
  }
}

/**
 * For recording the demo only (see demo/README.md): PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS makes
 * every process and container look that many hours older, so stand-in servers started a
 * minute ago look like the forgotten ones on a real machine. It changes how old things look,
 * never which process is which: stopping still checks each process's real start time.
 */
export function demoClockShiftSec(env: NodeJS.ProcessEnv = process.env): number {
  const hours = Number(env.PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS);
  return Number.isFinite(hours) && hours > 0 && hours <= 24 * 365 ? Math.round(hours * 3600) : 0;
}

/** Takes one snapshot of listening ports, processes and Docker containers on this machine. */
export async function takeSnapshot(opts: SnapshotOptions = {}): Promise<Snapshot> {
  const platform = opts.platform ?? process.platform;
  const takenAt = Date.now();
  const [base, docker] = await Promise.all([
    platformSnapshot(platform),
    opts.docker === false
      ? Promise.resolve({ status: 'missing' as const, containers: [] })
      : listContainers(opts.dockerTimeoutMs),
  ]);
  const shift = demoClockShiftSec();
  if (shift) {
    for (const p of base.processes.values()) p.elapsedSec += shift;
    for (const c of docker.containers) if (c.uptimeSec !== undefined) c.uptimeSec += shift;
  }
  const warnings = [...base.warnings];
  if ('message' in docker && docker.message) warnings.push(docker.message);
  return {
    platform: platform as Snapshot['platform'],
    takenAt,
    myUid: typeof process.getuid === 'function' ? process.getuid() : -1,
    ...base,
    containers: docker.containers,
    docker: docker.status,
    warnings,
  };
}

/** Details for specific pids (used to re-check a process right before acting on it). */
export async function processInfo(
  pids: number[],
  platform: NodeJS.Platform = process.platform,
): Promise<Map<number, ProcessInfo>> {
  switch (platform) {
    case 'darwin':
      return (await import('./darwin.js')).darwinProcessInfo(pids);
    case 'linux':
      return (await import('./linux.js')).linuxProcessInfo(pids);
    case 'win32':
      return (await import('./win32.js')).win32ProcessInfo(pids);
    default:
      return new Map();
  }
}
