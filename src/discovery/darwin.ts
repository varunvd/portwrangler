import { run } from '../exec.js';
import type { ProcessInfo, RawConnection, RawListener, Supervisor } from '../types.js';
import { parseLaunchctlList } from './launchctl.js';
import { LSOF_SOCKET_ARGS, parseLsofCwd, parseLsofSockets } from './lsof.js';
import { PS_COLUMNS, parsePs } from './ps.js';
import { ancestorsOf, type PlatformSnapshot } from './table.js';

const LSOF_HINT = 'lsof ships with macOS; check that /usr/sbin is on your PATH.';

async function cwdsOf(pids: number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map();
  const res = await run('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')], {
    okCodes: [1],
    hint: LSOF_HINT,
  }).catch(() => null);
  return res ? parseLsofCwd(res.stdout) : new Map();
}

/** Process details for specific pids (used to re-check a process right before acting on it). */
export async function darwinProcessInfo(pids: number[]): Promise<Map<number, ProcessInfo>> {
  if (pids.length === 0) return new Map();
  const [ps, cwds] = await Promise.all([
    run('ps', ['-ww', '-o', PS_COLUMNS, '-p', pids.join(',')], { okCodes: [1] }),
    cwdsOf(pids),
  ]);
  const procs = parsePs(ps.stdout);
  for (const p of procs.values()) {
    const dir = cwds.get(p.pid);
    if (dir) p.cwd = dir;
  }
  return procs;
}

export async function snapshotDarwin(): Promise<PlatformSnapshot> {
  const [sockets, ps, launchctl] = await Promise.all([
    run('lsof', LSOF_SOCKET_ARGS, { okCodes: [1], hint: LSOF_HINT }),
    run('ps', ['-A', '-ww', '-o', PS_COLUMNS], { hint: 'ps ships with macOS.' }),
    run('launchctl', ['list']).catch(() => null),
  ]);
  const { listeners, connections }: { listeners: RawListener[]; connections: RawConnection[] } =
    parseLsofSockets(sockets.stdout);
  const processes = parsePs(ps.stdout);

  const listenerPids = new Set(listeners.map((l) => l.pid).filter((p): p is number => p !== null));
  const interesting = new Set<number>();
  for (const pid of listenerPids) for (const a of ancestorsOf(pid, processes, true)) interesting.add(a);
  const cwds = await cwdsOf([...interesting]);
  for (const [pid, cwd] of cwds) {
    const p = processes.get(pid);
    if (p) p.cwd = cwd;
  }

  const supervisors = new Map<number, Supervisor>();
  if (launchctl) {
    for (const [pid, label] of parseLaunchctlList(launchctl.stdout)) {
      // Only direct children of launchd are restarted by it; ignore app helpers it also lists.
      if (processes.get(pid)?.ppid === 1) supervisors.set(pid, { kind: 'launchd', label });
    }
  }

  return { listeners, connections, processes, supervisors, warnings: [] };
}
