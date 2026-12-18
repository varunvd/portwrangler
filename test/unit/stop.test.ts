import { describe, expect, it, vi } from 'vitest';
import {
  executeStop,
  executeStops,
  freedBytes,
  planStop,
  stopSummary,
  supervisorHint,
  wouldFree,
  type StopDeps,
  type StopPlan,
  type StopPlanResult,
  type StopResult,
} from '../../src/actions/stop.js';
import { protectedReason, sameProcess, selfAndAncestors } from '../../src/safety.js';
import type { ProcessInfo } from '../../src/types.js';
import { ME, bind, machine, proc, snapshot, svc } from '../helpers/fakes.js';

describe('planStop', () => {
  const { services, snap } = machine();
  const byId = (id: string) => services.find((s) => s.id === id)!;

  it('stops the launcher and everything it started', () => {
    const res = planStop(byId('pid:4100'), snap, services);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.plan.rootPid).toBe(4000);
    expect(res.plan.targets.map((t) => t.pid).sort()).toEqual([4000, 4100]);
    expect(res.plan.details[0]).toBe('It was started by "npm run dev" (pid 4000), which stops too.');
    // next dev (300 MB) and the "npm run dev" that started it (50 MB).
    expect(res.plan.freesBytes).toBe(350 * 1024 * 1024);
  });

  it('says which other listed services stop with it', () => {
    const procs = [proc(10, 1, 'turbo dev'), proc(11, 10, 'next dev'), proc(12, 10, 'vite')];
    const snap2 = snapshot(procs);
    const launcher = {
      pid: 10,
      command: 'turbo dev',
      pretty: 'turbo dev',
      startedAt: 'start-10',
      sharedWith: [],
    };
    const a = svc({ id: 'pid:11', name: 'next dev', pid: 11, ports: [bind(3000)], launcher });
    const b = svc({ id: 'pid:12', name: 'vite', pid: 12, ports: [bind(5173)], launcher });
    const res = planStop(a, snap2, [a, b]);
    expect(res.ok && res.plan.alsoStops.map((s) => s.id)).toEqual(['pid:12']);
    expect(res.ok && res.plan.details).toContain('Also stops :5173 vite (started together).');
  });

  it('refuses read-only processes and supervised services, with the right command', () => {
    expect(planStop(byId('pid:22'), snap, services)).toMatchObject({ ok: false });
    expect(planStop(byId('pid:6000'), snap, services)).toMatchObject({
      ok: false,
      hint: 'To stop it for good, run: brew services stop redis',
    });
  });

  it('never includes a child that belongs to another user', () => {
    const procs = [
      proc(10, 1, 'npm run dev'),
      proc(11, 10, 'node server.js'),
      proc(12, 10, 'sudo something', { uid: 0, user: 'root' }),
    ];
    const s = svc({
      id: 'pid:11',
      name: 'node server.js',
      pid: 11,
      ports: [bind(3000)],
      launcher: {
        pid: 10,
        command: 'npm run dev',
        pretty: 'npm run dev',
        startedAt: 'start-10',
        sharedWith: [],
      },
    });
    const res = planStop(s, snapshot(procs), [s]);
    expect(res.ok && res.plan.targets.map((t) => t.pid).sort()).toEqual([10, 11]);
  });

  it('refuses when the launcher is PortWrangler’s own terminal', () => {
    const procs = [
      proc(10, 1, 'zsh'),
      proc(11, 10, 'node server.js'),
      proc(process.pid, 10, 'node portwrangler'),
    ];
    const s = svc({
      id: 'pid:11',
      name: 'node server.js',
      pid: 11,
      ports: [bind(3000)],
      launcher: { pid: 10, command: 'zsh', pretty: 'zsh', startedAt: 'start-10', sharedWith: [] },
    });
    const res = planStop(s, snapshot(procs), [s]);
    expect(!res.ok && res.reason).toMatch(/PortWrangler itself or the terminal/);
  });

  it('gives the systemd and launchd commands for supervised services', () => {
    expect(supervisorHint({ kind: 'systemd', label: 'api.service', user: true }, 1000)).toBe(
      'systemctl --user stop api.service',
    );
    expect(supervisorHint({ kind: 'launchd', label: 'com.example.agent' }, 501)).toBe(
      'launchctl bootout gui/501/com.example.agent',
    );
  });
});

describe('safety rules', () => {
  const ctx = { myUid: ME, selfPids: new Set([999]) };
  it('protects init, PortWrangler, other users and the operating system', () => {
    expect(protectedReason(proc(1, 0, 'launchd'), ctx)).toMatch(/init/);
    expect(protectedReason(proc(999, 1, 'node pw'), ctx)).toMatch(/PortWrangler itself/);
    expect(protectedReason(proc(50, 1, 'nginx', { uid: 0, user: 'root' }), ctx)).toMatch(/never uses sudo/);
    expect(protectedReason(proc(51, 1, '/usr/sbin/cupsd -l'), ctx)).toMatch(/operating system/);
    expect(protectedReason(proc(52, 1, 'x', { exe: '/System/Library/foo' }), ctx)).toMatch(
      /operating system/,
    );
    expect(protectedReason(proc(53, 1, 'node server.js'), ctx)).toBeNull();
  });

  it('finds PortWrangler’s ancestors', () => {
    const table = new Map<number, ProcessInfo>([
      [100, proc(100, 50, 'node pw')],
      [50, proc(50, 40, 'zsh')],
      [40, proc(40, 1, 'Terminal')],
    ]);
    expect([...selfAndAncestors(table, 100)].sort((a, b) => a - b)).toEqual([40, 50, 100]);
  });

  it('treats a reused pid as a different process', () => {
    const before = { pid: 5, startedAt: 'Mon 10:00', uid: ME, command: 'node a' };
    expect(sameProcess(before, proc(5, 1, 'node a', { startedAt: 'Mon 10:00' }))).toBe(true);
    expect(sameProcess(before, proc(5, 1, 'node a', { startedAt: 'Tue 09:00' }))).toBe(false);
    expect(sameProcess(before, proc(5, 1, 'node a', { startedAt: 'Mon 10:00', uid: 0 }))).toBe(false);
    expect(sameProcess(before, undefined)).toBe(false);
  });
});

describe('executeStop', () => {
  const { services, snap } = machine();
  const plan = () => {
    const res = planStop(
      services.find((s) => s.id === 'pid:4100')!,
      snap,
      services,
    );
    if (!res.ok) throw new Error('expected a plan');
    return res.plan;
  };
  /** A fake OS: processes die when signalled (unless stubborn). */
  function fakeOs(opts: { stubborn?: number[]; replaced?: number[] } = {}) {
    const alive = new Set([4000, 4100]);
    const signals: [number, string][] = [];
    const deps: StopDeps = {
      platform: 'darwin',
      myUid: ME,
      verify: async (pids) =>
        new Map(
          pids
            .filter((p) => alive.has(p))
            .map((p) => [
              p,
              { ...snap.processes.get(p)!, ...(opts.replaced?.includes(p) ? { startedAt: 'later' } : {}) },
            ]),
        ),
      signal: (pid, sig) => {
        signals.push([pid, sig]);
        if (sig === 'SIGKILL' || !opts.stubborn?.includes(pid)) alive.delete(pid);
      },
      isAlive: (pid) => alive.has(pid),
    };
    return { deps, signals, alive };
  }

  it('sends SIGTERM to the launcher and its children, and only that', async () => {
    const os = fakeOs();
    expect(await executeStop(plan(), {}, os.deps)).toEqual({ status: 'stopped' });
    expect(os.signals).toEqual([
      [4000, 'SIGTERM'],
      [4100, 'SIGTERM'],
    ]);
  });

  it('reports processes that ignore SIGTERM and never sends SIGKILL unless forced', async () => {
    const os = fakeOs({ stubborn: [4100] });
    const res = await executeStop(plan(), { timeoutMs: 300 }, os.deps);
    expect(res.status).toBe('still-running');
    expect(os.signals.some(([, s]) => s === 'SIGKILL')).toBe(false);
    // The launcher exited on SIGTERM; its stubborn child is still running and gets SIGKILL when forced.
    const forced = await executeStop(plan(), { timeoutMs: 300, force: true }, os.deps);
    expect(forced).toEqual({ status: 'stopped' });
    expect(os.signals.filter(([, s]) => s === 'SIGKILL')).toEqual([[4100, 'SIGKILL']]);
    expect(os.alive.size).toBe(0);
  });

  it('refuses when the pid now belongs to a different process', async () => {
    const os = fakeOs({ replaced: [4000] });
    const res = await executeStop(plan(), {}, os.deps);
    expect(res.status).toBe('changed');
    expect(os.signals).toEqual([]);
  });

  it('skips a child that was replaced in the meantime', async () => {
    const os = fakeOs({ replaced: [4100] });
    expect(await executeStop(plan(), {}, os.deps)).toEqual({ status: 'stopped' });
    expect(os.signals).toEqual([[4000, 'SIGTERM']]);
  });

  it('does nothing when the process already exited', async () => {
    const os = fakeOs();
    os.alive.clear();
    const signal = vi.fn();
    expect(await executeStop(plan(), {}, { ...os.deps, signal })).toEqual({ status: 'stopped' });
    expect(signal).not.toHaveBeenCalled();
  });
});

describe('stopping several at once', () => {
  const { services, snap } = machine();
  const planFor = (id: string) => {
    const res = planStop(
      services.find((s) => s.id === id)!,
      snap,
      services,
    );
    if (!res.ok) throw new Error('expected a plan');
    return res.plan;
  };

  it('summarises a plan in one sentence', () => {
    expect(stopSummary(planFor('pid:4100'))).toBe(
      'Stopping it ends 2 processes (about 350 MB), including "npm run dev" (pid 4000) that started it.',
    );
    expect(stopSummary(planFor('pid:5000'))).toBe('Stopping it ends 1 process (about 80 MB).');
    expect(stopSummary(planFor('container:abc123def456'))).toBe('Stopping it runs: docker stop shop-db-1');
  });

  it('stops plans that share a launcher once, and counts their memory once', async () => {
    const a = planFor('pid:4100');
    const b = { ...a, service: services.find((s) => s.id === 'pid:4200')! }; // same launcher tree
    const c = planFor('pid:5000');
    const stop = vi.fn(async (): Promise<StopResult> => ({ status: 'stopped' }));
    const seen: string[] = [];
    const outcomes = await executeStops([a, b, c], stop, (p) => seen.push(p.service.id));
    expect(stop).toHaveBeenCalledTimes(2);
    expect(outcomes.map((o) => o.result.status)).toEqual(['stopped', 'stopped', 'stopped']);
    expect(seen.sort()).toEqual(['pid:4100', 'pid:4200', 'pid:5000']);
    expect(freedBytes(outcomes)).toBe(430 * 1024 * 1024);
  });

  it('reports a failed stop without stopping the others', async () => {
    const stop = vi.fn(async (plan: StopPlan): Promise<StopResult> => {
      if (plan.service.id === 'pid:5000') throw new Error('boom');
      return { status: 'stopped' };
    });
    const outcomes = await executeStops([planFor('pid:4100'), planFor('pid:5000')], stop);
    expect(outcomes[1]!.result).toEqual({ status: 'failed', reason: 'boom' });
    expect(freedBytes(outcomes)).toBe(350 * 1024 * 1024);
  });

  it('works out beforehand what stopping several would free, a shared launcher once', () => {
    const MB = 1024 * 1024;
    const a = planFor('pid:4100');
    const byId = (id: string) => services.find((s) => s.id === id)!;
    const plans = new Map<string, StopPlanResult>([
      ['pid:4100', { ok: true, plan: a }],
      ['pid:4200', { ok: true, plan: { ...a, service: byId('pid:4200') } }], // same launcher tree
      ['pid:5000', { ok: true, plan: planFor('pid:5000') }],
      ['pid:6000', planStop(byId('pid:6000'), snap, services)], // kept running by launchd: not stopped
      ['container:abc123def456', planStop(byId('container:abc123def456'), snap, services)],
    ]);
    const res = wouldFree(
      ['pid:4100', 'pid:4200', 'pid:5000', 'pid:6000', 'container:abc123def456'].map(byId),
      (s) => plans.get(s.id)!,
    );
    expect(plans.get('pid:6000')!.ok).toBe(false);
    expect(res.each.get('pid:4100')).toBe(350 * MB);
    expect(res.each.get('pid:4200')).toBe(350 * MB);
    expect(res.each.get('pid:6000')).toBe(10 * MB); // its own memory
    expect(res.each.has('container:abc123def456')).toBe(false); // not measured: no figure, not 0
    expect(res.total).toBe((350 + 80 + 10) * MB);
  });
});
