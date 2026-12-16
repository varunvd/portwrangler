import type { ProcessInfo } from './types.js';

/** Who a process is, as recorded when the list was taken. Used to refuse acting on a different process later. */
export interface Identity {
  pid: number;
  startedAt: string;
  uid: number;
  command: string;
}

export function identityOf(p: ProcessInfo): Identity {
  return { pid: p.pid, startedAt: p.startedAt, uid: p.uid, command: p.command };
}

/** Executables that belong to the operating system. PortWrangler never signals these. */
export const SYSTEM_PATH =
  /^\/(System|sbin|usr\/sbin|usr\/libexec|Library\/Apple|usr\/lib\/systemd|lib\/systemd)\//;

export interface SafetyContext {
  /** The current user's uid (-1 when unknown, e.g. on Windows). */
  myUid: number;
  /** PortWrangler's own pid and its ancestors (the terminal it runs in). */
  selfPids: Set<number>;
}

/** PortWrangler's pid plus every ancestor in `table`. */
export function selfAndAncestors(table: Map<number, ProcessInfo>, pid = process.pid): Set<number> {
  const out = new Set<number>([pid]);
  let cur = table.get(pid);
  while (cur && cur.ppid > 1 && !out.has(cur.ppid)) {
    out.add(cur.ppid);
    cur = table.get(cur.ppid);
  }
  return out;
}

/**
 * Why PortWrangler must not signal this process, or null when it may (after
 * the user confirms). These rules are checked again on fresh process
 * information right before any signal is sent.
 */
export function protectedReason(p: ProcessInfo, ctx: SafetyContext): string | null {
  if (p.pid <= 1) return 'it is the system init process';
  if (ctx.selfPids.has(p.pid)) return 'it is PortWrangler itself or the terminal running it';
  if (ctx.myUid >= 0 && p.uid !== ctx.myUid) {
    return `it belongs to ${p.user || `uid ${p.uid}`}, and PortWrangler only stops your own processes (it never uses sudo)`;
  }
  const exe = p.exe ?? p.command.split(/\s+/)[0] ?? '';
  if (SYSTEM_PATH.test(exe)) return 'it is part of the operating system';
  return null;
}

/** True when `fresh` is the same process that was recorded as `before` (same pid, start time and owner). */
export function sameProcess(before: Identity, fresh: ProcessInfo | undefined): boolean {
  return (
    !!fresh && fresh.pid === before.pid && fresh.startedAt === before.startedAt && fresh.uid === before.uid
  );
}
