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

/** PortWrangler's pid plus every ancestor in `table` (and its parent, even where the table has no parents). */
export function selfAndAncestors(table: Map<number, ProcessInfo>, pid = process.pid): Set<number> {
  const out = new Set<number>([pid]);
  if (pid === process.pid && process.ppid > 0) out.add(process.ppid);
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
  const windows = windowsSystemReason(p);
  if (windows) return windows;
  if (ctx.selfPids.has(p.pid)) return 'it is PortWrangler itself or the terminal running it';
  if (ctx.myUid >= 0 && p.uid !== ctx.myUid) {
    return `it belongs to ${p.user || `uid ${p.uid}`}, and PortWrangler only stops your own processes (it never uses sudo)`;
  }
  const exe = p.exe ?? p.command.split(/\s+/)[0] ?? '';
  if (SYSTEM_PATH.test(exe)) return 'it is part of the operating system';
  return null;
}

/**
 * Windows processes PortWrangler never touches: the System process and
 * everything in session 0, where Windows runs its services.
 */
export function windowsSystemReason(p: ProcessInfo): string | null {
  if (p.session === undefined) return null;
  if (p.pid <= 4) return 'it is part of Windows';
  if (p.session === 0) return 'it is a Windows service (it runs in session 0)';
  return null;
}

/**
 * True when `fresh` is the same process that was recorded as `before`: same
 * pid, start time and owner. Windows gives no start time cheaply, so there the
 * program name must match instead.
 */
export function sameProcess(before: Identity, fresh: ProcessInfo | undefined): boolean {
  if (!fresh || fresh.pid !== before.pid || fresh.uid !== before.uid) return false;
  return before.startedAt ? fresh.startedAt === before.startedAt : fresh.command === before.command;
}

/**
 * The only way PortWrangler sends a signal. Refuses pid 0 and 1, negative pids
 * (whole process groups), PortWrangler itself and the process that started it,
 * whatever the caller decided.
 */
export function safeKill(pid: number, signal: NodeJS.Signals): void {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) {
    throw new Error(`PortWrangler never signals pid ${pid}.`);
  }
  process.kill(pid, signal);
}

const ESCALATION = /^(sudo|doas|pkexec|su|runas|gsudo)(\.exe)?$/i;

/** True for a command that gains other privileges (sudo and friends). PortWrangler never runs one. */
export function isPrivilegeEscalation(argv: readonly string[]): boolean {
  const program = (argv[0] ?? '').split(/[\\/]/).pop() ?? '';
  return ESCALATION.test(program);
}

/** A container id as `docker ps --no-trunc` prints it. Nothing else is ever passed to docker. */
export function isContainerId(id: string): boolean {
  return /^[0-9a-f]{12,64}$/.test(id);
}
