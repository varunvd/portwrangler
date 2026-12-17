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
