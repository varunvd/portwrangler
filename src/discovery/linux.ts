import { readFile, readdir, readlink } from 'node:fs/promises';
import { ToolMissingError, run } from '../exec.js';
import type { ProcessInfo, RawConnection, RawListener, Snapshot } from '../types.js';
import { LSOF_SOCKET_ARGS, parseLsofSockets } from './lsof.js';
import { parseProcNetTcp, procNetToSockets } from './procnet.js';
import {
  formatArgv,
  parseBootTime,
  parseCmdline,
  parsePasswd,
  parseProcStat,
  parseProcStatus,
} from './procfs.js';
import { SS_ARGS, parseSs } from './ss.js';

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
          if (m && wanted.has(Number(m[1]))) inodeToPid.set(Number(m[1]), Number(pid));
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

let passwdCache: Map<number, string> | null = null;
async function userName(uid: number): Promise<string> {
  passwdCache ??= parsePasswd((await readText('/etc/passwd')) ?? '');
  return passwdCache.get(uid) ?? String(uid);
}

/** Process details straight from /proc, so Linux needs no ps. */
export async function linuxProcessInfo(pids: number[]): Promise<Map<number, ProcessInfo>> {
  const out = new Map<number, ProcessInfo>();
  if (pids.length === 0) return out;
  const [statText, uptimeText] = await Promise.all([readText('/proc/stat'), readText('/proc/uptime')]);
  const btime = parseBootTime(statText ?? '');
  const uptime = Number((uptimeText ?? '0').split(/\s+/)[0]);

  await Promise.all(
    pids.map(async (pid) => {
      const base = `/proc/${pid}`;
      const [stat, status, cmdline] = await Promise.all([
        readText(`${base}/stat`),
        readText(`${base}/status`),
        readText(`${base}/cmdline`),
      ]);
      const st = stat ? parseProcStat(stat) : null;
      if (!st || !status) return;
      const { uid, rssBytes } = parseProcStatus(status);
      const startSec = st.startTicks / CLK_TCK;
      const elapsedSec = Math.max(0, Math.round(uptime - startSec));
      const cpuTimeSec = st.cpuTicks / CLK_TCK;
      const argv = parseCmdline(cmdline ?? '');
      const info: ProcessInfo = {
        pid,
        ppid: st.ppid,
        uid,
        user: await userName(uid),
        cpuPercent: elapsedSec > 0 ? Math.round((cpuTimeSec / elapsedSec) * 1000) / 10 : 0,
        rssBytes,
        elapsedSec,
        cpuTimeSec,
        startedAt: new Date((btime + startSec) * 1000).toISOString(),
        command: argv.length ? formatArgv(argv) : `[${st.comm}]`,
      };
      const [cwd, exe] = await Promise.all([
        readlink(`${base}/cwd`).catch(() => undefined),
        readlink(`${base}/exe`).catch(() => undefined),
      ]);
      if (cwd) info.cwd = cwd;
      if (exe) info.exe = exe.replace(/ \(deleted\)$/, '');
      out.set(pid, info);
    }),
  );
  return out;
}

export async function snapshotLinux(): Promise<Snapshot> {
  const takenAt = Date.now();
  const warnings: string[] = [];
  const { listeners, connections } = await linuxSockets(warnings);
  const pids = [...new Set(listeners.map((l) => l.pid).filter((p): p is number => p !== null))];
  const processes = await linuxProcessInfo(pids);
  return { platform: 'linux', takenAt, listeners, connections, processes, warnings };
}
