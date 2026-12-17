import { readFile } from 'node:fs/promises';
import { run } from '../exec.js';
import type { RawListener } from '../types.js';
import { parseLsofSockets } from './lsof.js';
import { parseProcStat } from './procfs.js';

/** Ports that `rootPid`, or any process it started, listens on. Used to find the port of a command just started. */
export async function portsUnder(
  rootPid: number,
  platform: NodeJS.Platform = process.platform,
): Promise<number[]> {
  let listeners: RawListener[];
  let parentOf: (pid: number) => Promise<number | undefined>;
  if (platform === 'darwin') {
    const [lsof, ps] = await Promise.all([
      run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcuRtnPT'], { okCodes: [1] }),
      run('ps', ['-A', '-o', 'pid=,ppid=']),
    ]);
    listeners = parseLsofSockets(lsof.stdout).listeners;
    const parents = new Map<number, number>();
    for (const line of ps.stdout.split('\n')) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number);
      if (pid && ppid !== undefined && !Number.isNaN(ppid)) parents.set(pid, ppid);
    }
    parentOf = async (pid) => parents.get(pid);
  } else if (platform === 'linux') {
    const { linuxSockets } = await import('./linux.js');
    listeners = (await linuxSockets([])).listeners;
    parentOf = async (pid) => {
      try {
        return parseProcStat(await readFile(`/proc/${pid}/stat`, 'utf8'))?.ppid;
      } catch {
        return undefined;
      }
    };
  } else {
    return [];
  }
  const ports = new Set<number>();
  for (const l of listeners) {
    let pid: number | undefined = l.pid ?? undefined;
    for (let depth = 0; pid !== undefined && pid > 1 && depth < 32; depth++) {
      if (pid === rootPid) {
        ports.add(l.port);
        break;
      }
      pid = await parentOf(pid);
    }
  }
  return [...ports].sort((a, b) => a - b);
}
