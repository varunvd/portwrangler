import type { ProcessInfo, RawConnection, RawListener, Supervisor } from '../types.js';

/** What each platform module returns; index.ts adds Docker and metadata. */
export interface PlatformSnapshot {
  listeners: RawListener[];
  connections: RawConnection[];
  processes: Map<number, ProcessInfo>;
  supervisors: Map<number, Supervisor>;
  warnings: string[];
}

/** pid followed by its ancestors (closest first), stopping before pid 0/1 or on a cycle. */
export function ancestorsOf(pid: number, table: Map<number, ProcessInfo>, includeSelf = false): number[] {
  const out: number[] = includeSelf ? [pid] : [];
  const seen = new Set<number>([pid]);
  let cur = table.get(pid);
  while (cur && cur.ppid > 1 && !seen.has(cur.ppid)) {
    seen.add(cur.ppid);
    out.push(cur.ppid);
    cur = table.get(cur.ppid);
  }
  return out;
}

/** Builds ppid -> child pids. */
export function childrenMap(table: Map<number, ProcessInfo>): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const p of table.values()) {
    let list = out.get(p.ppid);
    if (!list) out.set(p.ppid, (list = []));
    list.push(p.pid);
  }
  return out;
}

/** pid and all its descendants. */
export function subtreeOf(pid: number, children: Map<number, number[]>): number[] {
  const out: number[] = [];
  const stack = [pid];
  const seen = new Set<number>();
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    out.push(cur);
    for (const c of children.get(cur) ?? []) stack.push(c);
  }
  return out;
}
