/** Pure parsers for Linux /proc files, kept separate so they can be unit-tested anywhere. */

export interface ProcStat {
  /** One letter: R running, S sleeping, Z zombie (exited, not yet reaped), ... */
  state: string;
  pid: number;
  comm: string;
  ppid: number;
  /** utime + stime in clock ticks. */
  cpuTicks: number;
  /** Start time in clock ticks after boot. */
  startTicks: number;
}

/** Parses /proc/<pid>/stat. The command name may contain spaces and parentheses. */
export function parseProcStat(text: string): ProcStat | null {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const pid = Number(text.slice(0, open).trim());
  const comm = text.slice(open + 1, close);
  const f = text
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  // f[0] is state (field 3 in proc(5)), so field N is f[N - 3].
  const ppid = Number(f[1]);
  const utime = Number(f[11]);
  const stime = Number(f[12]);
  const startTicks = Number(f[19]);
  if ([pid, ppid, utime, stime, startTicks].some((n) => Number.isNaN(n))) return null;
  return { pid, comm, state: f[0] ?? '?', ppid, cpuTicks: utime + stime, startTicks };
}

/** Pulls the real uid and VmRSS (bytes) from /proc/<pid>/status. */
export function parseProcStatus(text: string): { uid: number; rssBytes: number } {
  const uid = Number(/^Uid:\s+(\d+)/m.exec(text)?.[1] ?? -1);
  const rssKb = Number(/^VmRSS:\s+(\d+)\s+kB/m.exec(text)?.[1] ?? 0);
  return { uid, rssBytes: rssKb * 1024 };
}

/** /proc/<pid>/cmdline is NUL-separated. Arguments with spaces are quoted for display. */
/**
 * Parses /proc/<pid>/cmdline: arguments separated by NULs. Trailing NULs are the terminator, or
 * the padding left when a process renamed itself, so they are dropped.
 */
export function parseCmdline(buf: string): string[] {
  const argv = buf.split('\0');
  while (argv.length && argv[argv.length - 1] === '') argv.pop();
  return argv;
}

/**
 * A process that renamed itself ("npm run dev", "next-server (v15.1.0)") has written its new name
 * over its arguments, so /proc shows one string with spaces. Returns that name, which is all that
 * is left (and what `ps` shows), or null for ordinary arguments.
 */
export function processTitle(argv: string[]): string | null {
  return argv.length === 1 && /\s/.test(argv[0]!) ? argv[0]! : null;
}

export function formatArgv(argv: string[]): string {
  return argv.map((a) => (a === '' || /[\s"'$`\\]/.test(a) ? JSON.stringify(a) : a)).join(' ');
}

/** Parses /etc/passwd into uid -> name. */
export function parsePasswd(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of text.split('\n')) {
    const [name, , uid] = line.split(':');
    if (name && uid && /^\d+$/.test(uid)) out.set(Number(uid), name);
  }
  return out;
}

/** btime (boot time, epoch seconds) from /proc/stat. */
export function parseBootTime(text: string): number {
  return Number(/^btime\s+(\d+)/m.exec(text)?.[1] ?? 0);
}

/**
 * Finds the systemd service a process runs under from /proc/<pid>/cgroup.
 * Only the innermost cgroup counts: a dev server started from a terminal lives
 * in a ".scope" (not supervised) even though "user@1000.service" is further up.
 */
export function parseCgroupUnit(text: string): { label: string; user: boolean; path: string } | null {
  for (const line of text.split('\n')) {
    // cgroup v2: "0::/path"; v1 lines look like "1:name=systemd:/path".
    const m = /^\d+:(?:name=systemd)?:(\/.*)$/.exec(line.trim());
    if (!m) continue;
    const segments = m[1]!.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    if (!last || !last.endsWith('.service') || /^user@\d+\.service$/.test(last)) return null;
    return { label: last, user: segments.some((s) => /^user@\d+\.service$/.test(s)), path: m[1]! };
  }
  return null;
}

/**
 * Living in a unit's cgroup is not enough to be "supervised": systemd only
 * restarts a unit's main process, whose parent is init (system units) or the
 * user's "systemd --user" manager. Everything a service starts (for example
 * every job a CI runner launches) shares its cgroup but is not restarted.
 */
export function isSystemdMainProcess(p: { ppid: number }, parent: { command: string } | undefined): boolean {
  return p.ppid === 1 || (!!parent && /(^|\/)systemd\s+--user\b/.test(parent.command));
}

/** Where the list of processes in a cgroup can be: cgroup v2, then the v1 layouts. */
export function cgroupProcsFiles(path: string): string[] {
  return ['/sys/fs/cgroup', '/sys/fs/cgroup/unified', '/sys/fs/cgroup/systemd'].map(
    (base) => `${base}${path}/cgroup.procs`,
  );
}

/** Parses cgroup.procs: one pid per line. */
export function parseCgroupProcs(text: string): number[] {
  return text
    .split('\n')
    .map((l) => Number(l.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/**
 * A parent of init is not enough either: a process whose parent exited is handed to init too
 * (a server a CI job left running, or one started with nohup in a service's shell). systemd
 * started the unit's main process first, so it is the oldest one left in the unit's cgroup;
 * a process handed over later is younger, and systemd would not restart it.
 */
export function isOldestInCgroup(
  pid: number,
  members: number[],
  startOf: (pid: number) => number | undefined,
): boolean {
  const own = startOf(pid);
  if (own === undefined) return true;
  return members.every((other) => other === pid || (startOf(other) ?? Infinity) >= own);
}
