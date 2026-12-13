import type { ProcessInfo, Snapshot } from '../types.js';

/** Takes one snapshot of listening ports and their processes on this machine. */
export async function takeSnapshot(platform: NodeJS.Platform = process.platform): Promise<Snapshot> {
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

/** Details for arbitrary pids (used for parent processes and re-checks before killing). */
export async function processInfo(
  pids: number[],
  platform: NodeJS.Platform = process.platform,
): Promise<Map<number, ProcessInfo>> {
  switch (platform) {
    case 'darwin':
      return (await import('./darwin.js')).darwinProcessInfo(pids);
    case 'linux':
      return (await import('./linux.js')).linuxProcessInfo(pids);
    default:
      return new Map();
  }
}
