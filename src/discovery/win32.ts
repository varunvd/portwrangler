import { run } from '../exec.js';
import { parseNetstat, parseTasklist } from './windows.js';
import type { PlatformSnapshot } from './table.js';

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
