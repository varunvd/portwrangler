import { run } from '../exec.js';
import type { Snapshot } from '../types.js';
import { parseNetstat, parseTasklist } from './windows.js';

/** Basic Windows support: ports, owning process name and memory. No project grouping yet. */
export async function snapshotWin32(): Promise<Snapshot> {
  const takenAt = Date.now();
  const [ns, tl] = await Promise.all([
    run('netstat', ['-ano'], { hint: 'netstat ships with Windows.' }),
    run('tasklist', ['/FO', 'CSV', '/NH'], { hint: 'tasklist ships with Windows.' }),
  ]);
  const { listeners, connections } = parseNetstat(ns.stdout);
  const all = parseTasklist(tl.stdout);
  const pids = new Set(listeners.map((l) => l.pid));
  const processes = new Map([...all].filter(([pid]) => pids.has(pid)));
  return {
    platform: 'win32',
    takenAt,
    listeners,
    connections,
    processes,
    warnings: ['Windows support is basic: ports and processes only, no project grouping yet.'],
  };
}
