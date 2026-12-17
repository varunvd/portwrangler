import { run } from '../exec.js';
import type { ProcessInfo } from '../types.js';
import { parseNetstat, parseTasklist } from './windows.js';
import type { PlatformSnapshot } from './table.js';

/** Process details for specific pids (used to re-check a process right before stopping it). */
export async function win32ProcessInfo(pids: number[]): Promise<Map<number, ProcessInfo>> {
  if (pids.length === 0) return new Map();
  const res = await run('tasklist', ['/FO', 'CSV', '/NH'], { hint: 'tasklist ships with Windows.' });
  const all = parseTasklist(res.stdout);
  const out = new Map<number, ProcessInfo>();
  for (const pid of pids) {
    const p = all.get(pid);
    if (p) out.set(pid, p);
  }
  return out;
}

/** Basic Windows support: ports, owning process name and memory. No project grouping yet. */
export async function snapshotWin32(): Promise<PlatformSnapshot> {
  const [ns, tl] = await Promise.all([
    run('netstat', ['-ano'], { hint: 'netstat ships with Windows.' }),
    run('tasklist', ['/FO', 'CSV', '/NH'], { hint: 'tasklist ships with Windows.' }),
  ]);
  const { listeners, connections } = parseNetstat(ns.stdout);
  const processes = parseTasklist(tl.stdout);
  return {
    listeners,
    connections,
    processes,
    supervisors: new Map(),
    warnings: ['Windows support is basic: ports and processes only, no project grouping yet.'],
  };
}
