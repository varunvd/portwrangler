import { spawn } from 'node:child_process';
import { accessSync, closeSync, constants, openSync, statSync, writeSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { isRunning } from '../discovery/alive.js';
import { processInfo } from '../discovery/index.js';
import { waitForPortFree } from '../discovery/port.js';
import { tildify } from '../format.js';
import { isWorkerLike, splitCommand } from '../lineage.js';
import { isContainerId, isPrivilegeEscalation } from '../safety.js';
import type { Service } from '../services.js';
import { addManaged, findManaged, logFileFor } from '../state.js';
import type { Snapshot } from '../types.js';
import {
  executeStop,
  planStop,
  type Refusal,
  type StopDeps,
  type StopPlan,
  type StopResult,
} from './stop.js';

export interface RestartPlan {
  kind: 'process' | 'container';
  service: Service;
  stop?: StopPlan;
  argv: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  commandText: string;
  /** Base name for the log file. */
  logName: string;
  port?: number;
  containerId?: string;
  /** "managed": started by PortWrangler, so the exact argv is known. "captured": read from the OS. */
  source: 'managed' | 'captured';
  title: string;
  details: string[];
}

export type RestartPlanResult = { ok: true; plan: RestartPlan } | Refusal;

/** Finds an executable the way a shell would: a path relative to `cwd`, or a name on PATH. */
export function resolveExecutable(cmd: string, cwd: string, pathEnv = process.env.PATH ?? ''): string | null {
  const isExec = (p: string) => {
    try {
      accessSync(p, constants.X_OK);
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (!cmd) return null;
  if (cmd.includes('/') || cmd.includes('\\')) {
    const p = isAbsolute(cmd) ? cmd : resolve(cwd, cmd);
    return isExec(p) ? p : null;
  }
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, cmd);
    if (isExec(p)) return p;
  }
  return null;
}

/** Quotes an argv for display so it can be copied into a shell. */
export function shellQuote(argv: string[]): string {
  return argv.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');
}

export interface RestartDeps {
  /** Reads the original environment (Linux only). */
  readEnviron?: (pid: number) => Promise<Record<string, string> | null>;
  platform?: NodeJS.Platform;
}

function supervisorRestartHint(svc: Service): string {
  const s = svc.supervisor!;
  if (s.kind === 'launchd') {
    const brew = /^homebrew\.mxcl\.(.+)$/.exec(s.label);
    return brew ? `brew services restart ${brew[1]}` : `launchctl kickstart -k gui/$(id -u)/${s.label}`;
  }
  return s.user ? `systemctl --user restart ${s.label}` : `sudo systemctl restart ${s.label}`;
}

/** Works out what "restart" would run, without running anything. */
export async function planRestart(
  svc: Service,
  snapshot: Snapshot,
  all: Service[] = [],
  deps: RestartDeps = {},
): Promise<RestartPlanResult> {
  const platform = deps.platform ?? process.platform;
  if (svc.kind === 'container') {
    const c = svc.container!;
    return {
      ok: true,
      plan: {
        kind: 'container',
        service: svc,
        argv: ['docker', 'restart', c.id],
        cwd: process.cwd(),
        commandText: `docker restart ${c.name}`,
        logName: c.name,
        containerId: c.id,
        source: 'captured',
        title: `Restart container ${c.name}`,
        details: [`Runs: docker restart ${c.name}`],
      },
    };
  }
  if (svc.actionable && svc.supervisor) {
    return {
      ok: false,
      reason: `${svc.name} is managed by ${svc.supervisor.kind} (${svc.supervisor.label}).`,
      hint: `Restart it with: ${supervisorRestartHint(svc)}`,
    };
  }
  if (platform === 'win32') {
    return { ok: false, reason: 'Restart is not available on Windows yet.' };
  }
  const stopped = planStop(svc, snapshot, all);
  if (!stopped.ok) return stopped;
  const stop = stopped.plan;
  const root = snapshot.processes.get(stop.rootPid!);
  if (!root) return { ok: false, reason: 'The process is no longer running.' };

  const listener = svc.pid !== undefined ? snapshot.processes.get(svc.pid) : undefined;
  const managed =
    findManaged(root.pid, root.startedAt) ??
    (listener ? findManaged(listener.pid, listener.startedAt) : undefined);

  let argv: string[];
  let cwd: string;
  let source: RestartPlan['source'];
  if (managed) {
    argv = managed.argv;
    cwd = managed.cwd;
    source = 'managed';
  } else {
    if (isWorkerLike(root.command)) {
      return {
        ok: false,
        reason: `The process renamed itself ("${root.command}"), so the command that started it is unknown.`,
        hint: 'Stop it and start it again yourself, or start it with "portwrangler run -- <command>" next time.',
      };
    }
    argv = root.argv ?? splitCommand(root.command);
    if (!root.cwd)
      return { ok: false, reason: 'The folder it was started in is not visible, so it cannot be restarted.' };
    cwd = root.cwd;
    source = 'captured';
  }
  if (isPrivilegeEscalation(argv)) {
    return { ok: false, reason: `It was started with ${argv[0]}, and PortWrangler never runs ${argv[0]}.` };
  }
  if (!resolveExecutable(argv[0] ?? '', cwd)) {
    return {
      ok: false,
      reason: `"${argv[0]}" cannot be found, so the original command cannot be run again.`,
      hint: 'The process may have renamed itself, or it was started with a different PATH.',
    };
  }

  let env: NodeJS.ProcessEnv | undefined;
  let envNote: string;
  const original = platform === 'linux' && deps.readEnviron ? await deps.readEnviron(root.pid) : null;
  if (original) {
    env = original;
    envNote = 'With the environment variables it was started with.';
  } else {
    envNote =
      platform === 'darwin'
        ? 'With your current environment variables (macOS does not show the original ones).'
        : 'With your current environment variables.';
  }
  const commandText = shellQuote(argv);
  const logName = `${svc.project?.name ?? 'process'}-${svc.ports[0]?.port ?? root.pid}`;
  const details = [
    `Stops pid ${root.pid}${root.pid !== svc.pid ? ` ("${svc.launcher?.pretty}")` : ''}, then runs:`,
    `  $ ${commandText}`,
    `  in ${tildify(cwd)}`,
    envNote,
    ...stop.details.filter((d) => d.startsWith('Also stops')),
    `Its output will go to a log file you can follow with l.`,
  ];
  const plan: RestartPlan = {
    kind: 'process',
    service: svc,
    stop,
    argv,
    cwd,
    commandText,
    logName,
    source,
    title: `Restart ${svc.name}`,
    details,
  };
  if (env) plan.env = env;
  if (svc.ports[0]) plan.port = svc.ports[0].port;
  return { ok: true, plan };
}

export type RestartResult =
  | { status: 'started'; pid: number; logFile: string }
  | { status: 'restarted' }
  | Exclude<StopResult, { status: 'stopped' }>;

/** Starts a command detached from the terminal, with output appended to `logFile`. */
export async function spawnDetached(
  argv: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  logFile: string,
  header: string,
): Promise<number> {
  if (isPrivilegeEscalation(argv)) throw new Error(`PortWrangler never runs ${argv[0]}.`);
  const fd = openSync(logFile, 'a', 0o600);
  try {
    writeSync(fd, header);
    const child = spawn(argv[0]!, argv.slice(1), { cwd, env, detached: true, stdio: ['ignore', fd, fd] });
    return await new Promise<number>((resolvePid, reject) => {
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolvePid(child.pid!);
      });
    });
  } finally {
    closeSync(fd);
  }
}

/** Stops the service, waits for its port to free up, starts the command again and remembers it. */
export async function executeRestart(
  plan: RestartPlan,
  opts: { force?: boolean } = {},
  deps: StopDeps = {},
): Promise<RestartResult> {
  if (plan.kind === 'container') {
    const { run } = await import('../exec.js');
    if (!isContainerId(plan.containerId ?? '')) {
      return { status: 'failed', reason: `"${plan.containerId}" is not a container id.` };
    }
    try {
      await run('docker', ['restart', plan.containerId!], { timeoutMs: 60_000 });
      return { status: 'restarted' };
    } catch (err) {
      return { status: 'failed', reason: err instanceof Error ? err.message : String(err) };
    }
  }
  const stopped = await executeStop(plan.stop!, opts, deps);
  if (stopped.status !== 'stopped') return stopped;
  if (plan.port !== undefined && !(await waitForPortFree(plan.port, 10_000))) {
    return {
      status: 'failed',
      reason: `:${plan.port} is still in use after stopping, so nothing was started.`,
    };
  }
  const logFile = logFileFor(plan.logName);
  const header = `\n--- ${new Date().toISOString()} portwrangler restart: ${plan.commandText} (in ${plan.cwd}) ---\n`;
  let pid: number;
  try {
    pid = await spawnDetached(plan.argv, plan.cwd, plan.env ?? process.env, logFile, header);
  } catch (err) {
    return {
      status: 'failed',
      reason: `Could not start ${plan.argv[0]}: ${err instanceof Error ? err.message : err}`,
    };
  }
  const info = (await processInfo([pid])).get(pid);
  if (info) {
    addManaged(
      {
        pid,
        startedAt: info.startedAt,
        argv: plan.argv,
        cwd: plan.cwd,
        logFile,
        name: plan.logName,
        createdAt: Date.now(),
      },
      (e) => isRunning(e.pid),
    );
  }
  return { status: 'started', pid, logFile };
}
