export type Platform = 'darwin' | 'linux' | 'win32';

/** One listening TCP socket as reported by the OS. */
export interface RawListener {
  /** Bound address as printed by the OS tool, e.g. "127.0.0.1", "::", "*". */
  address: string;
  port: number;
  family: 4 | 6;
  /** Owning process, or null when the OS hides it (another user's or a system process). */
  pid: number | null;
  /** Short process name if the tool reported one. */
  processName?: string;
  /** Socket owner uid when the tool reports it (Linux). */
  uid?: number;
}

/** An established TCP connection; only the local side matters to us. */
export interface RawConnection {
  localPort: number;
  remotePort: number;
  pid: number | null;
}

export interface ProcessInfo {
  pid: number;
  ppid: number;
  uid: number;
  user: string;
  /** Recent CPU usage as reported by ps (percent of one core). */
  cpuPercent: number;
  /** Resident memory in bytes. */
  rssBytes: number;
  /** Seconds since the process started. */
  elapsedSec: number;
  /** Total CPU time used since start, in seconds. */
  cpuTimeSec: number;
  /** Start time as printed by `ps -o lstart` (used to detect PID reuse). */
  startedAt: string;
  /** Full command line. */
  command: string;
  /** Executable path, when known. */
  exe?: string;
  /** Working directory, when visible to the current user. */
  cwd?: string;
}

export interface Snapshot {
  platform: Platform;
  takenAt: number;
  listeners: RawListener[];
  connections: RawConnection[];
  processes: Map<number, ProcessInfo>;
  /** Human-readable problems that did not stop discovery (missing tools, timeouts). */
  warnings: string[];
}
