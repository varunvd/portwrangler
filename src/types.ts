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
  /** Recent CPU usage (percent of one core). macOS: decaying average; Linux: average since start. */
  cpuPercent: number;
  /** Resident memory in bytes. */
  rssBytes: number;
  /** Seconds since the process started. */
  elapsedSec: number;
  /** Total CPU time used since start, in seconds. */
  cpuTimeSec: number;
  /** Start time as reported by the OS (used to detect PID reuse). */
  startedAt: string;
  /** Full command line (or the process title, if the process renamed itself). */
  command: string;
  /** Exact argv when the OS exposes it (Linux /proc/<pid>/cmdline). */
  argv?: string[];
  /** Executable path, when known. */
  exe?: string;
  /** Working directory, when visible to the current user. */
  cwd?: string;
  /** Windows session number (0 is the services session). */
  session?: number;
}

/** Something that restarts a process by itself if it dies. */
export interface Supervisor {
  kind: 'launchd' | 'systemd';
  /** launchd label (e.g. homebrew.mxcl.postgresql@16) or systemd unit (e.g. nginx.service). */
  label: string;
  /** systemd: whether the unit is a user unit (systemctl --user). */
  user?: boolean;
}

export interface ContainerPort {
  hostAddress: string;
  hostPort: number;
  containerPort: number;
  protocol: 'tcp' | 'udp';
}

export interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  /** Approximate seconds since the container (re)started, parsed from the status text. */
  uptimeSec?: number;
  ports: ContainerPort[];
  labels: Record<string, string>;
  composeProject?: string;
  composeService?: string;
  composeWorkingDir?: string;
}

export type DockerStatus = 'ok' | 'missing' | 'not-running' | 'timeout' | 'error';

export interface Snapshot {
  platform: Platform;
  takenAt: number;
  /** uid of the user running PortWrangler (-1 on Windows). */
  myUid: number;
  listeners: RawListener[];
  connections: RawConnection[];
  /**
   * Process table. On macOS and Linux this holds every process (so parents and
   * children can be followed); cwd/exe are filled in only for listeners and
   * their ancestors.
   */
  processes: Map<number, ProcessInfo>;
  supervisors: Map<number, Supervisor>;
  containers: ContainerInfo[];
  docker: DockerStatus;
  /** Human-readable problems that did not stop discovery (missing tools, timeouts). */
  warnings: string[];
}
