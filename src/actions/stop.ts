import { isRunning } from '../discovery/alive.js';
import { processInfo } from '../discovery/index.js';
import { childrenMap, subtreeOf } from '../discovery/table.js';
import { run } from '../exec.js';
import { humanBytes } from '../format.js';
import {
  identityOf,
  isContainerId,
  protectedReason,
  safeKill,
  sameProcess,
  selfAndAncestors,
  type Identity,
} from '../safety.js';
import type { Service } from '../services.js';
import type { ProcessInfo, Snapshot, Supervisor } from '../types.js';

export type Refusal = { ok: false; reason: string; hint?: string };

export interface StopPlan {
  kind: 'process' | 'container';
  service: Service;
  /** The launcher and everything it started, as recorded in the snapshot. */
  targets: Identity[];
  rootPid?: number;
  containerId?: string;
  /** Other listed services that end too, because they share the launcher. */
  alsoStops: Service[];
  freesBytes: number;
  /** One line: what will be stopped. */
  title: string;
  /** Extra lines for the confirmation prompt. */
  details: string[];
}

export type StopPlanResult = { ok: true; plan: StopPlan } | Refusal;

/** The command that stops a supervised service for good (PortWrangler only suggests it). */
export function supervisorHint(s: Supervisor, uid: number): string {
  if (s.kind === 'launchd') {
    const brew = /^homebrew\.mxcl\.(.+)$/.exec(s.label);
    return brew ? `brew services stop ${brew[1]}` : `launchctl bootout gui/${uid}/${s.label}`;
  }
  return s.user ? `systemctl --user stop ${s.label}` : `sudo systemctl stop ${s.label}`;
}

function ports(s: Service): string {
  return s.ports.map((p) => `:${p.port}`).join(' ');
}

/** Works out exactly what "stop" would do, without doing it. */
export function planStop(svc: Service, snapshot: Snapshot, all: Service[] = []): StopPlanResult {
  if (svc.kind === 'container') {
    const c = svc.container!;
    return {
      ok: true,
      plan: {
        kind: 'container',
        service: svc,
        targets: [],
        containerId: c.id,
        alsoStops: [],
        freesBytes: 0,
        title: `Stop container ${c.name} (${ports(svc)})`,
        details: [`Runs: docker stop ${c.name}`],
      },
    };
  }
  if (!svc.actionable || svc.pid === undefined) {
    return { ok: false, reason: svc.readOnlyReason ?? 'PortWrangler does not manage this process.' };
  }
  if (svc.supervisor) {
    const label = svc.supervisor.kind === 'launchd' ? 'launchd' : 'systemd';
    return {
      ok: false,
      reason: `${svc.name} is kept running by ${label} (${svc.supervisor.label}); it would start again right away.`,
      hint: `To stop it for good, run: ${supervisorHint(svc.supervisor, snapshot.myUid)}`,
    };
  }

  const table = snapshot.processes;
  const rootPid = svc.launcher?.pid ?? svc.pid;
  const ctx = { myUid: snapshot.myUid, selfPids: selfAndAncestors(table) };
  const root = table.get(rootPid);
  if (!root) return { ok: false, reason: `Process ${rootPid} is no longer running.` };
  const rootProblem = protectedReason(root, ctx);
  if (rootProblem) return { ok: false, reason: `PortWrangler will not stop ${svc.name}: ${rootProblem}.` };

  // Everything the launcher started, minus anything protected (another user's child, PortWrangler itself).
  const procs = subtreeOf(rootPid, childrenMap(table))
    .map((pid) => table.get(pid))
    .filter((p): p is ProcessInfo => !!p && protectedReason(p, ctx) === null);
  const pidSet = new Set(procs.map((p) => p.pid));
  const alsoStops = all.filter((o) => o.id !== svc.id && o.pid !== undefined && pidSet.has(o.pid));
  const freesBytes = procs.reduce((n, p) => n + p.rssBytes, 0);

  const details: string[] = [];
  if (rootPid !== svc.pid)
    details.push(`It was started by "${svc.launcher!.pretty}" (pid ${rootPid}), which stops too.`);
  for (const o of alsoStops) details.push(`Also stops ${ports(o)} ${o.name} (started together).`);
  details.push(
    `${procs.length} process${procs.length === 1 ? '' : 'es'}${freesBytes ? `, about ${humanBytes(freesBytes)} of memory` : ''}.`,
  );
  return {
    ok: true,
    plan: {
      kind: 'process',
      service: svc,
      targets: procs.map(identityOf),
      rootPid,
      alsoStops,
      freesBytes,
      title: `Stop ${svc.name} on ${ports(svc)} (pid ${svc.pid})`,
      details,
    },
  };
}

export type StopResult =
  | { status: 'stopped' }
  | { status: 'still-running'; remaining: Identity[] }
  | { status: 'changed'; reason: string }
  | { status: 'failed'; reason: string };

export interface StopDeps {
  /** Fresh process details, used to re-check identity right before signalling. */
  verify?: (pids: number[]) => Promise<Map<number, ProcessInfo>>;
  signal?: (pid: number, sig: NodeJS.Signals) => void;
  isAlive?: (pid: number) => boolean;
  myUid?: number;
  platform?: NodeJS.Platform;
  /** Runs docker and taskkill (tests pass a fake). */
  run?: (file: string, args: string[], opts: { timeoutMs: number }) => Promise<unknown>;
}

async function stopContainer(id: string, runTool: NonNullable<StopDeps['run']>): Promise<StopResult> {
  if (!isContainerId(id)) return { status: 'failed', reason: `"${id}" is not a container id.` };
  try {
    await runTool('docker', ['stop', id], { timeoutMs: 30_000 });
    return { status: 'stopped' };
  } catch (err) {
    return { status: 'failed', reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Stops what `planStop` described: re-checks that every process is still the
 * same one (pid + start time + owner), sends SIGTERM, waits, and only sends
 * SIGKILL when `force` is set (which the UI asks for separately).
 */
export async function executeStop(
  plan: StopPlan,
  opts: { force?: boolean; timeoutMs?: number } = {},
  deps: StopDeps = {},
): Promise<StopResult> {
  const runTool = deps.run ?? run;
  if (plan.kind === 'container') return stopContainer(plan.containerId ?? '', runTool);
  const platform = deps.platform ?? process.platform;
  const verify = deps.verify ?? ((pids: number[]) => processInfo(pids, platform));
  const signal = deps.signal ?? safeKill;
  const isAlive = deps.isAlive ?? ((pid: number) => isRunning(pid, platform));
  const myUid = deps.myUid ?? (typeof process.getuid === 'function' ? process.getuid() : -1);
  const timeoutMs = opts.timeoutMs ?? 5000;

  const fresh = await verify(plan.targets.map((t) => t.pid));
  const root = plan.targets.find((t) => t.pid === plan.rootPid);
  const rootNow = root ? fresh.get(root.pid) : undefined;
  if (root && rootNow && !sameProcess(root, rootNow)) {
    return {
      status: 'changed',
      reason: `pid ${root.pid} now belongs to a different process; nothing was stopped.`,
    };
  }
  // Only signal processes that are still exactly the ones recorded and still ours.
  // (The launcher may already be gone while a child it started is still running.)
  const live = plan.targets.filter((t) => {
    const f = fresh.get(t.pid);
    return sameProcess(t, f) && (myUid < 0 || f!.uid === myUid);
  });
  if (live.length === 0) return { status: 'stopped' };

  if (platform === 'win32') {
    // taskkill ends the process and the processes it started (/T), as Windows knows them.
    const target = live.find((t) => t.pid === plan.rootPid) ?? live[0]!;
    if (target.pid <= 4 || target.pid === process.pid || target.pid === process.ppid) {
      return { status: 'failed', reason: `PortWrangler never stops pid ${target.pid}.` };
    }
    try {
      const args = ['/PID', String(target.pid), '/T', ...(opts.force ? ['/F'] : [])];
      await runTool('taskkill', args, { timeoutMs: 15_000 });
      return { status: 'stopped' };
    } catch (err) {
      return { status: 'failed', reason: err instanceof Error ? err.message : String(err) };
    }
  }

  const send = (targets: Identity[], sig: NodeJS.Signals) => {
    for (const t of targets) {
      try {
        signal(t.pid, sig);
      } catch {
        /* already gone */
      }
    }
  };
  const waitGone = async (targets: Identity[], ms: number): Promise<Identity[]> => {
    const deadline = Date.now() + ms;
    let remaining = targets;
    for (;;) {
      remaining = remaining.filter((t) => isAlive(t.pid));
      if (remaining.length === 0 || Date.now() >= deadline) return remaining;
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  send(live, 'SIGTERM');
  let remaining = await waitGone(live, timeoutMs);
  if (remaining.length && opts.force) {
    // Re-check before escalating: a pid could have been reused while we waited.
    const again = await verify(remaining.map((t) => t.pid));
    remaining = remaining.filter((t) => sameProcess(t, again.get(t.pid)));
    send(remaining, 'SIGKILL');
    remaining = await waitGone(remaining, 3000);
  }
  return remaining.length ? { status: 'still-running', remaining } : { status: 'stopped' };
}

/**
 * One sentence on what stopping does, for places that show the service just
 * above it: 'Stopping it ends 2 processes (about 300 MB), including "npm run
 * dev" (pid 4000) that started it.'
 */
export function stopSummary(plan: StopPlan): string {
  const svc = plan.service;
  if (plan.kind === 'container')
    return `Stopping it runs: docker stop ${svc.container?.name ?? plan.containerId}`;
  const n = plan.targets.length;
  const parts = [
    `Stopping it ends ${n} process${n === 1 ? '' : 'es'}${plan.freesBytes ? ` (about ${humanBytes(plan.freesBytes)})` : ''}`,
  ];
  if (plan.rootPid !== undefined && plan.rootPid !== svc.pid && svc.launcher) {
    parts.push(`including "${svc.launcher.pretty}" (pid ${plan.rootPid}) that started it`);
  }
  if (plan.alsoStops.length) {
    parts.push(`and ${plan.alsoStops.map((o) => `${ports(o)} ${o.name}`).join(', ')}, started with it`);
  }
  return `${parts.join(', ')}.`;
}

/** Identifies what a plan signals, so plans that share a launcher or container run once. */
export function stopKey(plan: StopPlan): string {
  return plan.containerId
    ? `container:${plan.containerId}`
    : `pid:${plan.rootPid ?? plan.targets[0]?.pid ?? '?'}`;
}

/**
 * Runs several stop plans at the same time. Plans that stop the same process
 * tree or container share one stop. `onResult` reports each plan as it ends.
 */
export async function executeStops(
  plans: StopPlan[],
  stop: (plan: StopPlan) => Promise<StopResult>,
  onResult?: (plan: StopPlan, result: StopResult) => void,
): Promise<{ plan: StopPlan; result: StopResult }[]> {
  const running = new Map<string, Promise<StopResult>>();
  return Promise.all(
    plans.map(async (plan) => {
      const key = stopKey(plan);
      let pending = running.get(key);
      if (!pending) {
        pending = stop(plan).catch((err: unknown): StopResult => ({
          status: 'failed',
          reason: err instanceof Error ? err.message : String(err),
        }));
        running.set(key, pending);
      }
      const result = await pending;
      onResult?.(plan, result);
      return { plan, result };
    }),
  );
}

/**
 * Memory that stopping these services would free: what their stop plans end (a launcher
 * such as `npm run dev` included), counting a shared launcher once. A service PortWrangler
 * would not stop counts with its own memory. `each` has no figure for a service whose memory is
 * not known, such as a container (Docker does not report it here), rather than "0 KB".
 */
export function wouldFree(
  services: Service[],
  plan: (s: Service) => StopPlanResult,
): { total: number; each: Map<string, number> } {
  const each = new Map<string, number>();
  const counted = new Map<string, number>();
  for (const s of services) {
    const res = plan(s);
    const bytes = res.ok ? res.plan.freesBytes : (s.memoryBytes ?? 0);
    if (bytes > 0) each.set(s.id, bytes);
    counted.set(res.ok ? stopKey(res.plan) : `service:${s.id}`, bytes);
  }
  return { total: [...counted.values()].reduce((a, b) => a + b, 0), each };
}

/** Memory freed by the plans that stopped, counting a shared launcher once. */
export function freedBytes(outcomes: { plan: StopPlan; result: StopResult }[]): number {
  const counted = new Map<string, number>();
  for (const o of outcomes)
    if (o.result.status === 'stopped') counted.set(stopKey(o.plan), o.plan.freesBytes);
  return [...counted.values()].reduce((a, b) => a + b, 0);
}
