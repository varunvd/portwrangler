import { readFile, readdir, readlink } from 'node:fs/promises';
import { ToolMissingError, run } from '../exec.js';
import type { ProcessInfo, RawConnection, RawListener, Supervisor } from '../types.js';
import { LSOF_SOCKET_ARGS, parseLsofSockets } from './lsof.js';
import { parseProcNetTcp, procNetToSockets } from './procnet.js';
import {
  cgroupProcsFiles,
  formatArgv,
  isOldestInCgroup,
  isSystemdMainProcess,
  parseBootTime,
  parseCgroupProcs,
  parseCgroupUnit,
  parseCmdline,
  parsePasswd,
  parseProcStat,
  parseProcStatus,
  processTitle,
} from './procfs.js';
import { SS_ARGS, parseSs } from './ss.js';
import { ancestorsOf, type PlatformSnapshot } from './table.js';

/** Clock ticks per second. 100 on every mainstream Linux build. */
const CLK_TCK = 100;

const SS_HINT = 'Install iproute2 (e.g. "sudo apt install iproute2") for faster results.';

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

async function socketsFromProc(): Promise<{ listeners: RawListener[]; connections: RawConnection[] }> {
  const [v4, v6] = await Promise.all([readText('/proc/net/tcp'), readText('/proc/net/tcp6')]);
  if (v4 === null && v6 === null) throw new Error('/proc/net/tcp is not readable');
  const entries = [...parseProcNetTcp(v4 ?? '', 4), ...parseProcNetTcp(v6 ?? '', 6)];
  const wanted = new Set(entries.filter((e) => e.state !== 'OTHER').map((e) => e.inode));
  const inodeToPid = new Map<number, number>();
  const pids = (await readdir('/proc')).filter((d) => /^\d+$/.test(d));
  await Promise.all(
    pids.map(async (pid) => {
      let fds: string[];
      try {
        fds = await readdir(`/proc/${pid}/fd`);
      } catch {
        return; // another user's process
      }
      for (const fd of fds) {
        try {
          const target = await readlink(`/proc/${pid}/fd/${fd}`);
          const m = /^socket:\[(\d+)\]$/.exec(target);
          if (m && wanted.has(Number(m[1])) && !inodeToPid.has(Number(m[1]))) {
            inodeToPid.set(Number(m[1]), Number(pid));
          }
        } catch {
          /* fd closed meanwhile */
        }
      }
    }),
  );
  return procNetToSockets(entries, inodeToPid);
}

/** Lists sockets with ss, falling back to /proc and then lsof. */
export async function linuxSockets(
  warnings: string[],
): Promise<{ listeners: RawListener[]; connections: RawConnection[] }> {
  // PORTWRANGLER_NO_SS exists so CI can exercise the /proc fallback on machines that have ss.
  if (!process.env.PORTWRANGLER_NO_SS) {
    try {
      const res = await run('ss', SS_ARGS, { hint: SS_HINT });
      return parseSs(res.stdout);
    } catch (err) {
      if (!(err instanceof ToolMissingError))
        warnings.push(`ss failed, reading /proc instead: ${String(err)}`);
    }
  }
  try {
    return await socketsFromProc();
  } catch (err) {
    warnings.push(`Reading /proc/net failed: ${String(err)}`);
  }
  const res = await run('lsof', LSOF_SOCKET_ARGS, {
    okCodes: [1],
    hint: 'Install iproute2 (provides "ss") or lsof.',
  });
  return parseLsofSockets(res.stdout);
}

/** The pids in a cgroup, or null when its list cannot be read. */
async function readCgroupProcs(path: string): Promise<number[] | null> {
  for (const file of cgroupProcsFiles(path)) {
    const text = await readText(file);
    if (text !== null) return parseCgroupProcs(text);
  }
  return null;
}

let passwdCache: Map<number, string> | null = null;
async function userName(uid: number): Promise<string> {
  passwdCache ??= parsePasswd((await readText('/etc/passwd')) ?? '');
  return passwdCache.get(uid) ?? String(uid);
}

async function readProcess(pid: number, btime: number, uptime: number): Promise<ProcessInfo | null> {
  const base = `/proc/${pid}`;
  const [stat, status, cmdline] = await Promise.all([
    readText(`${base}/stat`),
    readText(`${base}/status`),
    readText(`${base}/cmdline`),
  ]);
  const st = stat ? parseProcStat(stat) : null;
  if (!st || !status) return null;
  const { uid, rssBytes } = parseProcStatus(status);
  const startSec = st.startTicks / CLK_TCK;
  const elapsedSec = Math.max(0, Math.round(uptime - startSec));
  const cpuTimeSec = st.cpuTicks / CLK_TCK;
  const args = parseCmdline(cmdline ?? '');
  const title = processTitle(args);
  const argv = title ? [] : args;
  const info: ProcessInfo = {
    pid,
    ppid: st.ppid,
    uid,
    user: await userName(uid),
    cpuPercent: elapsedSec > 0 ? Math.round((cpuTimeSec / elapsedSec) * 1000) / 10 : 0,
    rssBytes,
    elapsedSec,
    cpuTimeSec,
    startedAt: new Date(Math.round((btime + startSec) * 1000)).toISOString(),
    command: title ?? (argv.length ? formatArgv(argv) : `[${st.comm}]`),
  };
  if (argv.length) info.argv = argv;
  return info;
}

async function addDetails(info: ProcessInfo): Promise<void> {
  const base = `/proc/${info.pid}`;
  const [cwd, exe] = await Promise.all([
    readlink(`${base}/cwd`).catch(() => undefined),
    readlink(`${base}/exe`).catch(() => undefined),
  ]);
  if (cwd) info.cwd = cwd;
  if (exe) info.exe = exe.replace(/ \(deleted\)$/, '');
}

async function clock(): Promise<{ btime: number; uptime: number }> {
  const [statText, uptimeText] = await Promise.all([readText('/proc/stat'), readText('/proc/uptime')]);
  return {
    btime: parseBootTime(statText ?? ''),
    uptime: Number((uptimeText ?? '0').split(/\s+/)[0]),
  };
}

/** Process details for specific pids straight from /proc. */
export async function linuxProcessInfo(pids: number[]): Promise<Map<number, ProcessInfo>> {
  const out = new Map<number, ProcessInfo>();
  if (pids.length === 0) return out;
  const { btime, uptime } = await clock();
  await Promise.all(
    pids.map(async (pid) => {
      const info = await readProcess(pid, btime, uptime);
      if (!info) return;
      await addDetails(info);
      out.set(pid, info);
    }),
  );
  return out;
}

/** Every process on the machine (no cwd/exe; those are added for the few that matter). */
async function processTable(): Promise<Map<number, ProcessInfo>> {
  const { btime, uptime } = await clock();
  const pids = (await readdir('/proc')).filter((d) => /^\d+$/.test(d)).map(Number);
  const out = new Map<number, ProcessInfo>();
  await Promise.all(
    pids.map(async (pid) => {
      const info = await readProcess(pid, btime, uptime);
      if (info) out.set(pid, info);
    }),
  );
  return out;
}

export async function snapshotLinux(): Promise<PlatformSnapshot> {
  const warnings: string[] = [];
  const [{ listeners, connections }, processes] = await Promise.all([linuxSockets(warnings), processTable()]);

  const interesting = new Set<number>();
  for (const l of listeners) {
    if (l.pid !== null) for (const a of ancestorsOf(l.pid, processes, true)) interesting.add(a);
  }
  const supervisors = new Map<number, Supervisor>();
  const members = new Map<string, Promise<number[] | null>>();
  const membersOf = (path: string) => {
    let list = members.get(path);
    if (!list) members.set(path, (list = readCgroupProcs(path)));
    return list;
  };
  const startOf = (pid: number) => {
    const started = processes.get(pid)?.startedAt;
    return started ? Date.parse(started) : undefined;
  };
  await Promise.all(
    [...interesting].map(async (pid) => {
      const p = processes.get(pid);
      if (!p) return;
      const [, cgroup] = await Promise.all([addDetails(p), readText(`/proc/${pid}/cgroup`)]);
      const unit = cgroup ? parseCgroupUnit(cgroup) : null;
      if (!unit || !isSystemdMainProcess(p, processes.get(p.ppid))) return;
      // When the cgroup cannot be read, keep treating it as supervised: stopping is then refused,
      // with the systemctl command to use instead, rather than stopping something that comes back.
      const inUnit = await membersOf(unit.path);
      if (inUnit && !isOldestInCgroup(pid, inUnit, startOf)) return;
      supervisors.set(pid, { kind: 'systemd', label: unit.label, user: unit.user });
    }),
  );
  return { listeners, connections, processes, supervisors, warnings };
}

/** The environment a process was started with (own processes only). Kept in memory, never written anywhere. */
export async function readEnviron(pid: number): Promise<Record<string, string> | null> {
  const text = await readText(`/proc/${pid}/environ`);
  if (text === null) return null;
  const env: Record<string, string> = {};
  for (const pair of text.split('\0')) {
    const eq = pair.indexOf('=');
    if (eq > 0) env[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return env;
}
