import { run } from '../exec.js';
import type { ProcessInfo, Snapshot } from '../types.js';
import { LSOF_SOCKET_ARGS, parseLsofCwd, parseLsofSockets } from './lsof.js';
import { PS_COLUMNS, parsePs, parsePsComm } from './ps.js';

const LSOF_HINT = 'lsof ships with macOS; check that /usr/sbin is on your PATH.';

/** Process details for the given pids using ps (plus lsof for working directories). */
export async function darwinProcessInfo(pids: number[]): Promise<Map<number, ProcessInfo>> {
  if (pids.length === 0) return new Map();
  const list = pids.join(',');
  const [ps, comm, cwd] = await Promise.all([
    run('ps', ['-ww', '-o', PS_COLUMNS, '-p', list], { okCodes: [1] }),
    run('ps', ['-o', 'pid=,comm=', '-p', list], { okCodes: [1] }),
    run('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', list], { okCodes: [1], hint: LSOF_HINT }).catch(() => null),
  ]);
  const procs = parsePs(ps.stdout);
  const exes = parsePsComm(comm.stdout);
  const cwds = cwd ? parseLsofCwd(cwd.stdout) : new Map<number, string>();
  for (const p of procs.values()) {
    const exe = exes.get(p.pid);
    if (exe) p.exe = exe;
    const dir = cwds.get(p.pid);
    if (dir) p.cwd = dir;
  }
  return procs;
}

export async function snapshotDarwin(): Promise<Snapshot> {
  const takenAt = Date.now();
  const res = await run('lsof', LSOF_SOCKET_ARGS, { okCodes: [1], hint: LSOF_HINT });
  const { listeners, connections } = parseLsofSockets(res.stdout);
  const pids = [...new Set(listeners.map((l) => l.pid).filter((p): p is number => p !== null))];
  const processes = await darwinProcessInfo(pids);
  return { platform: 'darwin', takenAt, listeners, connections, processes, warnings: [] };
}
