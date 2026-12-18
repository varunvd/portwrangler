import { isLocalReachable } from './discovery/address.js';
import { ancestorsOf, childrenMap, subtreeOf } from './discovery/table.js';
import { isInterpreterPath, lineageOf, parseCommand, type ParsedCommand } from './lineage.js';
import { humanDuration } from './format.js';
import { buildProcessEntries, type PortBinding, type ProcessEntry } from './model.js';
import { ProjectDetector, type ProjectInfo } from './project.js';
import { SYSTEM_PATH, windowsSystemReason } from './safety.js';
import type { ContainerInfo, DockerStatus, ProcessInfo, Snapshot, Supervisor } from './types.js';

/**
 * dev: your own process (a dev server, a script).
 * container: a Docker container with published ports.
 * service: started and kept alive by launchd/systemd or a package manager's service (brew services).
 * app: a desktop app's internal port (hidden by default).
 * system: another user's or an OS process (read-only, hidden by default).
 */
export type Category = 'dev' | 'container' | 'service' | 'app' | 'system';

export interface Launcher {
  pid: number;
  command: string;
  /** argv when the OS exposed it exactly (Linux). */
  argv?: string[];
  pretty: string;
  cwd?: string;
  startedAt: string;
  /** Other services started by the same launcher (stopping one stops these too). */
  sharedWith: string[];
}

export interface ContainerSummary {
  id: string;
  name: string;
  image: string;
  status: string;
  composeProject?: string;
  composeService?: string;
  composeWorkingDir?: string;
}

export interface Service {
  /** Stable within a snapshot: "pid:123", "container:abc123def456" or "hidden:22". */
  id: string;
  kind: 'process' | 'container';
  category: Category;
  /** Short command, e.g. "next dev" or "postgres (docker)". */
  name: string;
  ports: PortBinding[];
  pid?: number;
  /** Every process holding one of these sockets (pre-fork servers share one). */
  pids: number[];
  uid?: number;
  user?: string;
  command?: string;
  cwd?: string;
  startedAt?: string;
  uptimeSec?: number;
  /** Memory of the process and its children. */
  memoryBytes?: number;
  cpuPercent?: number;
  launcher?: Launcher;
  supervisor?: Supervisor;
  container?: ContainerSummary;
  project?: ProjectInfo;
  /** Set when the service looks forgotten: long-running with nobody using it. */
  forgotten?: { reason: string };
  /** False for processes PortWrangler will never stop (other users', system). */
  actionable: boolean;
  readOnlyReason?: string;
}

export type GroupKind = 'project' | 'compose' | 'other' | 'services' | 'apps' | 'system';

export interface Group {
  id: string;
  kind: GroupKind;
  name: string;
  project?: ProjectInfo;
  hiddenByDefault: boolean;
  services: Service[];
  memoryBytes: number;
}

export interface Overview {
  platform: Snapshot['platform'];
  takenAt: number;
  groups: Group[];
  services: Service[];
  docker: DockerStatus;
  warnings: string[];
}

export interface OverviewOptions {
  /** A service running at least this long with no connections and little CPU is "probably forgotten". */
  idleHours?: number;
  detector?: ProjectDetector;
}

export const DEFAULT_IDLE_HOURS = 4;
/** CPU % (summed over the process tree) worth mentioning in the forgotten reason. */
const BUSY_CPU_PERCENT = 2;

/** Processes that forward published container ports to the host. */
const DOCKER_PROXY =
  /^(com\.docker\.(backend|vpnkit)|vpnkit(-bridge)?|docker-proxy|rootlessport|rootlesskit|gvproxy|orbstack.*|limactl|ssh|qemu-system.*|krunkit|vfkit|podman)$/i;

const APP_PATH =
  /\.app\/Contents\/|^\/snap\/|^\/var\/lib\/flatpak\/|^\/usr\/share\/|^\/opt\/(?!homebrew\/|local\/)/;
const PACKAGE_SERVICE_PATH =
  /^\/(opt\/homebrew|usr\/local\/Cellar|usr\/local\/opt|home\/linuxbrew\/\.linuxbrew|opt\/local)\//;

function mergeBindings(into: PortBinding[], more: PortBinding[]): PortBinding[] {
  const byPort = new Map(into.map((b) => [b.port, { ...b, addresses: [...b.addresses] }]));
  for (const b of more) {
    const cur = byPort.get(b.port);
    if (!cur) byPort.set(b.port, { ...b, addresses: [...b.addresses] });
    else {
      for (const a of b.addresses) if (!cur.addresses.includes(a)) cur.addresses.push(a);
      cur.local ||= b.local;
      cur.activeConnections += b.activeConnections;
    }
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

/** Pre-fork servers (gunicorn, puma, nginx): children share the parent's socket. Keep the topmost. */
function foldSharedSockets(entries: ProcessEntry[], table: Map<number, ProcessInfo>): ProcessEntry[] {
  const byPid = new Map(entries.filter((e) => e.pid !== null).map((e) => [e.pid!, e]));
  const folded = new Set<number>();
  const extraPids = new Map<number, number[]>();
  for (const e of entries) {
    if (e.pid === null) continue;
    for (const anc of ancestorsOf(e.pid, table)) {
      const parent = byPid.get(anc);
      if (parent && parent.ports.some((p) => e.ports.some((q) => q.port === p.port))) {
        folded.add(e.pid);
        parent.ports = mergeBindings(parent.ports, e.ports);
        extraPids.set(anc, [...(extraPids.get(anc) ?? []), e.pid]);
        break;
      }
    }
  }
  const out = entries.filter((e) => e.pid === null || !folded.has(e.pid));
  for (const e of out)
    if (e.pid !== null && extraPids.has(e.pid)) (e as FoldedEntry).extraPids = extraPids.get(e.pid);
  return out;
}

type FoldedEntry = ProcessEntry & { extraPids?: number[] };

function containerSummary(c: ContainerInfo): ContainerSummary {
  const s: ContainerSummary = { id: c.id, name: c.name, image: c.image, status: c.status };
  if (c.composeProject) s.composeProject = c.composeProject;
  if (c.composeService) s.composeService = c.composeService;
  if (c.composeWorkingDir) s.composeWorkingDir = c.composeWorkingDir;
  return s;
}

function containerName(c: ContainerInfo): string {
  const image = c.image.split('@')[0]!.split('/').pop()!.split(':')[0]!;
  const label = c.composeService ?? c.name;
  return label === image ? `${label} (docker)` : `${label} (docker: ${image})`;
}

/** First absolute path argument that is not the executable, used when the cwd says nothing (cwd is "/"). */
function scriptDir(parsed: ParsedCommand): string | undefined {
  for (const a of parsed.argv.slice(1)) {
    if (a.startsWith('/') && !a.startsWith('/dev/')) return a.replace(/\/[^/]*$/, '') || '/';
  }
  return undefined;
}

/** Builds the project-grouped view from a snapshot. */
export async function buildOverview(snapshot: Snapshot, opts: OverviewOptions = {}): Promise<Overview> {
  const idleSec = (opts.idleHours ?? DEFAULT_IDLE_HOURS) * 3600;
  const detector = opts.detector ?? new ProjectDetector();
  const table = snapshot.processes;
  const children = childrenMap(table);
  const parsedCache = new Map<number, ParsedCommand>();
  const parse = (p: ProcessInfo) => {
    let c = parsedCache.get(p.pid);
    if (!c) parsedCache.set(p.pid, (c = parseCommand(p.command, p.argv)));
    return c;
  };

  // 1. Hand ports published by Docker to their containers.
  const containerByPort = new Map<number, ContainerInfo>();
  for (const c of snapshot.containers) {
    for (const p of c.ports) if (p.protocol === 'tcp') containerByPort.set(p.hostPort, c);
  }
  const containerActivity = new Map<string, Map<number, number>>();
  let entries = buildProcessEntries(snapshot).flatMap((e): ProcessEntry[] => {
    const proc = e.pid !== null ? table.get(e.pid) : undefined;
    const procName = proc ? parse(proc).program : e.name;
    const isProxy = e.pid === null || DOCKER_PROXY.test(e.name) || DOCKER_PROXY.test(procName);
    if (!isProxy) return [e];
    const keep: PortBinding[] = [];
    for (const b of e.ports) {
      const c = containerByPort.get(b.port);
      if (!c) {
        keep.push(b);
        continue;
      }
      let m = containerActivity.get(c.id);
      if (!m) containerActivity.set(c.id, (m = new Map()));
      m.set(b.port, (m.get(b.port) ?? 0) + b.activeConnections);
    }
    return keep.length ? [{ ...e, ports: keep }] : [];
  });

  // 2. Pre-fork servers.
  entries = foldSharedSockets(entries, table);

  // 3. Processes.
  const services: Service[] = [];
  const myUid = snapshot.myUid;
  for (const e of entries as FoldedEntry[]) {
    if (e.pid === null) {
      services.push({
        id: `hidden:${e.ports.map((p) => p.port).join(',')}`,
        kind: 'process',
        category: 'system',
        name: e.name === 'unknown' ? 'hidden process' : e.name,
        ports: e.ports,
        pids: [],
        ...(e.socketUid !== undefined ? { uid: e.socketUid } : {}),
        actionable: false,
        readOnlyReason: 'Owned by another user or by the system, so its details are hidden.',
      });
      continue;
    }
    const proc = e.process ?? table.get(e.pid);
    const base: Service = {
      id: `pid:${e.pid}`,
      kind: 'process',
      category: 'dev',
      name: e.name,
      ports: e.ports,
      pid: e.pid,
      pids: [e.pid, ...(e.extraPids ?? [])],
      actionable: true,
    };
    if (!proc) {
      // Windows, or the process exited between the two OS calls.
      services.push(base);
      continue;
    }
    const lin = lineageOf(proc, table, snapshot.supervisors, parse);
    const display = parse(lin.display);
    const listenerParsed = parse(proc);
    const tree = subtreeOf(lin.display.pid, children)
      .map((pid) => table.get(pid))
      .filter(Boolean) as ProcessInfo[];
    const svc: Service = {
      ...base,
      name: display.pretty,
      uid: proc.uid,
      user: proc.user,
      command: lin.display.command,
      startedAt: lin.root.startedAt,
      uptimeSec: lin.root.elapsedSec,
      memoryBytes: tree.reduce((s, p) => s + p.rssBytes, 0),
      cpuPercent: Math.round(tree.reduce((s, p) => s + p.cpuPercent, 0) * 10) / 10,
    };
    const cwd = lin.display.cwd ?? proc.cwd;
    if (cwd) svc.cwd = cwd;
    const rootParsed = parse(lin.root);
    svc.launcher = {
      pid: lin.root.pid,
      command: lin.root.command,
      pretty: rootParsed.pretty,
      startedAt: lin.root.startedAt,
      sharedWith: [],
      ...(lin.root.argv ? { argv: lin.root.argv } : {}),
      ...(lin.root.cwd ? { cwd: lin.root.cwd } : {}),
    };
    const supervisor = snapshot.supervisors.get(lin.root.pid) ?? snapshot.supervisors.get(proc.pid);
    if (supervisor) svc.supervisor = supervisor;

    const exePath = proc.exe ?? listenerParsed.argv[0] ?? '';
    if (myUid >= 0 && proc.uid !== myUid) {
      svc.category = 'system';
      svc.actionable = false;
      svc.readOnlyReason = `Owned by ${proc.user || `uid ${proc.uid}`}; PortWrangler only acts on your own processes.`;
    } else if (proc.pid <= 1 || SYSTEM_PATH.test(exePath) || windowsSystemReason(proc)) {
      svc.category = 'system';
      svc.actionable = false;
      svc.readOnlyReason = windowsSystemReason(proc)
        ? 'Part of Windows (a system process or service).'
        : 'Part of the operating system.';
    } else if (
      APP_PATH.test(exePath) &&
      !listenerParsed.interpreter &&
      // A process can rename itself (process.title): its executable still shows it is a script run
      // by node or python, even from /opt (where GitHub's runners keep Node.js).
      !isInterpreterPath(exePath)
    ) {
      svc.category = 'app';
    } else if (supervisor) {
      svc.category = 'service';
    } else {
      const project =
        (await detector.detect(svc.cwd)) ??
        (await detector.detect(lin.root.cwd)) ??
        (await detector.detect(scriptDir(display))) ??
        (await detector.detect(scriptDir(listenerParsed)));
      if (project) svc.project = project;
      // A daemon from Homebrew/MacPorts (not a script you ran with an interpreter) is a background service.
      else if (PACKAGE_SERVICE_PATH.test(exePath) && !listenerParsed.interpreter) svc.category = 'service';
    }
    services.push(svc);
  }

  // Services started by the same launcher stop together; tell each about the others.
  const byLauncher = new Map<number, Service[]>();
  for (const s of services) {
    if (!s.launcher) continue;
    const list = byLauncher.get(s.launcher.pid) ?? [];
    list.push(s);
    byLauncher.set(s.launcher.pid, list);
  }
  for (const list of byLauncher.values()) {
    if (list.length < 2) continue;
    for (const s of list) s.launcher!.sharedWith = list.filter((o) => o !== s).map((o) => o.id);
  }

  // 4. Containers.
  for (const c of snapshot.containers) {
    const tcp = c.ports.filter((p) => p.protocol === 'tcp');
    if (tcp.length === 0) continue;
    const activity = containerActivity.get(c.id);
    const ports = mergeBindings(
      [],
      tcp.map((p) => ({
        port: p.hostPort,
        addresses: [p.hostAddress],
        local: isLocalReachable(p.hostAddress),
        activeConnections: 0,
      })),
    );
    for (const b of ports) b.activeConnections = activity?.get(b.port) ?? 0;
    const svc: Service = {
      id: `container:${c.id.slice(0, 12)}`,
      kind: 'container',
      category: 'container',
      name: containerName(c),
      ports,
      pids: [],
      container: containerSummary(c),
      actionable: true,
    };
    if (c.uptimeSec !== undefined) svc.uptimeSec = c.uptimeSec;
    const project = await detector.detect(c.composeWorkingDir);
    if (project) svc.project = project;
    services.push(svc);
  }

  // 5. Probably forgotten: your own dev server or container, running for hours, nobody connected.
  //    CPU is not a requirement: a forgotten server that still burns CPU is worth knowing about.
  //    Services started together (turbo, concurrently) count as in use if any of them is.
  const inUse = (s: Service) => s.ports.some((p) => p.activeConnections > 0);
  const busyLaunchers = new Set(services.filter((s) => s.launcher && inUse(s)).map((s) => s.launcher!.pid));
  for (const s of services) {
    if (!s.actionable || (s.category !== 'dev' && s.category !== 'container')) continue;
    if (s.uptimeSec === undefined || s.uptimeSec < idleSec) continue;
    if (inUse(s) || (s.launcher && busyLaunchers.has(s.launcher.pid))) continue;
    const parts = [`running ${humanDuration(s.uptimeSec)}`, 'no open connections'];
    if ((s.cpuPercent ?? 0) >= BUSY_CPU_PERCENT) parts.push(`still using ${s.cpuPercent}% CPU`);
    const root = s.launcher ? table.get(s.launcher.pid) : undefined;
    if (root && root.ppid === 1 && !s.supervisor) parts.push('not attached to a terminal');
    s.forgotten = { reason: parts.join(', ') };
  }

  return {
    platform: snapshot.platform,
    takenAt: snapshot.takenAt,
    groups: groupServices(services),
    services,
    docker: snapshot.docker,
    warnings: snapshot.warnings,
  };
}

const KIND_ORDER: GroupKind[] = ['project', 'compose', 'other', 'services', 'apps', 'system'];

/** Groups services by project (then compose project, then category). */
export function groupServices(services: Service[]): Group[] {
  const groups = new Map<string, Group>();
  const add = (id: string, make: () => Omit<Group, 'services' | 'memoryBytes'>, s: Service) => {
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { ...make(), services: [], memoryBytes: 0 }));
    g.services.push(s);
    g.memoryBytes += s.memoryBytes ?? 0;
  };
  for (const s of services) {
    if (s.project) {
      const p = s.project;
      add(
        `project:${p.root}`,
        () => ({
          id: `project:${p.root}`,
          kind: 'project',
          name: p.name,
          project: p,
          hiddenByDefault: false,
        }),
        s,
      );
    } else if (s.category === 'container') {
      const cp = s.container?.composeProject;
      const id = cp ? `compose:${cp}` : 'compose:';
      add(id, () => ({ id, kind: 'compose', name: cp ?? 'Docker containers', hiddenByDefault: false }), s);
    } else if (s.category === 'service') {
      add(
        'services',
        () => ({ id: 'services', kind: 'services', name: 'Background services', hiddenByDefault: false }),
        s,
      );
    } else if (s.category === 'app') {
      add('apps', () => ({ id: 'apps', kind: 'apps', name: 'Desktop apps', hiddenByDefault: true }), s);
    } else if (s.category === 'system') {
      add(
        'system',
        () => ({
          id: 'system',
          kind: 'system',
          name: 'System and other users (read-only)',
          hiddenByDefault: true,
        }),
        s,
      );
    } else {
      add('other', () => ({ id: 'other', kind: 'other', name: 'Other', hiddenByDefault: false }), s);
    }
  }
  const firstPort = (s: Service) => s.ports[0]?.port ?? 0;
  for (const g of groups.values()) g.services.sort((a, b) => firstPort(a) - firstPort(b));
  return [...groups.values()].sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
      a.id.localeCompare(b.id),
  );
}
