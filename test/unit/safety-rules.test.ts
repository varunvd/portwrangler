/**
 * The safety rules PortWrangler promises, one block per rule. Behaviour that
 * other test files already cover in depth is named here so the list stays
 * complete; this file checks the rules end to end and scans the source so a
 * later change cannot quietly break them.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { isLocalUrl } from '../../src/actions/open.js';
import { planRestart } from '../../src/actions/restart.js';
import { executeStop, planStop, type StopDeps } from '../../src/actions/stop.js';
import { parseTasklist } from '../../src/discovery/windows.js';
import {
  identityOf,
  isContainerId,
  isPrivilegeEscalation,
  protectedReason,
  safeKill,
  sameProcess,
  selfAndAncestors,
} from '../../src/safety.js';
import { ME, bind, machine, proc, snapshot, svc } from '../helpers/fakes.js';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

function sources(dir = SRC): { file: string; text: string }[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name)
      ? [{ file: relative(SRC, path).split('\\').join('/'), text: readFileSync(path, 'utf8') }]
      : [];
  });
}

/** Source without comments, so a rule written in a comment does not count as code. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

function offenders(pattern: RegExp, allowed: string[] = []): string[] {
  return sources()
    .filter((s) => !allowed.includes(s.file) && pattern.test(code(s.text)))
    .map((s) => s.file);
}

describe('rule: never stop anything without confirmation (--yes skips it, for scripts)', () => {
  // The screen asks before kill and restart: test/ui/app.test.tsx ("kill asks first", "restart shows the command").
  // `portwrangler <port> --kill`, `run --on-busy stop`: test/unit/stop-flow.test.ts, test/unit/commands-safety.test.ts.
  // `clean`: test/ui/clean.test.tsx and test/unit/commands-safety.test.ts.
  it('every stop goes through planStop, which only describes; executeStop is called only after a confirmation', () => {
    const callers = sources()
      .filter((s) => /\bexecuteStops?\(/.test(code(s.text)))
      .map((s) => s.file)
      .sort();
    // Each of these asks first (or needs --yes): the screen, the plain-terminal flow, clean, restart (after its own confirmation).
    expect(callers).toEqual([
      'actions/restart.ts',
      'actions/stop.ts',
      'cli/stop-flow.ts',
      'commands/clean.ts',
      'ui/Clean.tsx',
      'ui/actions.ts',
    ]);
  });
});

describe('rule: only the current user’s own processes; never sudo; system processes are read-only', () => {
  const ctx = { myUid: ME, selfPids: new Set([999]) };

  it('refuses other users, pid 0 and 1, PortWrangler itself and the operating system', () => {
    expect(protectedReason(proc(10, 1, 'node server.js', { uid: 0, user: 'root' }), ctx)).toMatch(
      /never uses sudo/,
    );
    expect(protectedReason(proc(1, 0, 'launchd'), ctx)).toMatch(/init/);
    expect(protectedReason(proc(999, 1, 'node portwrangler'), ctx)).toMatch(/PortWrangler itself/);
    expect(protectedReason(proc(50, 1, '/usr/sbin/cupsd -l'), ctx)).toMatch(/operating system/);
    expect(protectedReason(proc(60, 1, '/System/Library/CoreServices/x'), ctx)).toMatch(/operating system/);
    expect(protectedReason(proc(70, 1, 'node /projects/shop/server.js'), ctx)).toBeNull();
  });

  it('counts the process that started PortWrangler as protected even without parent information', () => {
    expect(selfAndAncestors(new Map()).has(process.pid)).toBe(true);
    expect(selfAndAncestors(new Map()).has(process.ppid)).toBe(true);
  });

  it('signals only through safeKill, which refuses pid 0, 1, process groups, itself and its parent', () => {
    for (const pid of [0, 1, -1, -500, process.pid, process.ppid, Number.NaN, 1.5]) {
      expect(() => safeKill(pid, 'SIGTERM')).toThrow(/never signals/);
    }
    expect(offenders(/process\.kill\(/, ['safety.ts', 'discovery/alive.ts'])).toEqual([]);
    // alive.ts only asks whether a process exists (signal 0).
    expect(code(readFileSync(join(SRC, 'discovery/alive.ts'), 'utf8'))).toMatch(/process\.kill\(pid, 0\)/);
    expect(offenders(/\.kill\(\s*-/)).toEqual([]);
  });

  it('re-checks identity and ownership right before signalling', async () => {
    const { services, snap } = machine();
    const res = planStop(
      services.find((s) => s.id === 'pid:4100')!,
      snap,
      services,
    );
    if (!res.ok) throw new Error('expected a plan');
    const signal = vi.fn();
    // Same pids, but now owned by root: nothing may be signalled.
    const deps: StopDeps = {
      platform: 'darwin',
      myUid: ME,
      verify: async (pids) => new Map(pids.map((p) => [p, { ...snap.processes.get(p)!, uid: 0 }])),
      signal,
      isAlive: () => false,
    };
    expect(await executeStop(res.plan, {}, deps)).toEqual({ status: 'changed', reason: expect.any(String) });
    expect(signal).not.toHaveBeenCalled();
  });

  it('never runs sudo or another privilege tool, in code or when asked to', () => {
    expect(
      offenders(/\b(run|spawn|spawnSync|execFile|execFileSync)\(\s*['"`](sudo|doas|pkexec|su)['"`]/),
    ).toEqual([]);
    for (const argv of [
      ['sudo', 'node'],
      ['/usr/bin/sudo'],
      ['doas', 'x'],
      ['pkexec'],
      ['su'],
      ['C:\\\\bin\\\\gsudo.exe'],
    ]) {
      expect(isPrivilegeEscalation(argv)).toBe(true);
    }
    for (const argv of [['node'], ['npm', 'run', 'sudo'], ['sudoku'], []])
      expect(isPrivilegeEscalation(argv)).toBe(false);
  });

  it('never runs a shell: no exec(), no shell: true', () => {
    expect(offenders(/shell:\s*true/)).toEqual([]);
    const childProcessImports = sources().flatMap((s) =>
      [...code(s.text).matchAll(/import\s*\{([^}]*)\}\s*from\s*'node:child_process'/g)].flatMap((m) =>
        m[1]!
          .split(',')
          .map((n) => n.replace(/\btype\b/, '').trim())
          .filter(Boolean),
      ),
    );
    for (const name of childProcessImports) {
      expect(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'ChildProcess']).toContain(name);
    }
  });

  it('treats Windows system processes and services as read-only', () => {
    const tasks = parseTasklist(
      [
        '"System","4","Services","0","2,124 K"',
        '"svchost.exe","1234","Services","0","12,000 K"',
        '"node.exe","5678","Console","1","80,000 K"',
      ].join('\r\n'),
    );
    const winCtx = { myUid: -1, selfPids: new Set<number>() };
    expect(protectedReason(tasks.get(4)!, winCtx)).toMatch(/part of Windows/);
    expect(protectedReason(tasks.get(1234)!, winCtx)).toMatch(/Windows service/);
    expect(protectedReason(tasks.get(5678)!, winCtx)).toBeNull();
  });

  it('on Windows, checks the program name again before taskkill', async () => {
    const node = { ...proc(5678, 0, 'node.exe', { uid: -1, startedAt: '' }), session: 1 };
    const snap = snapshot([node], { myUid: -1 });
    const s = svc({
      id: 'pid:5678',
      name: 'node.exe',
      pid: 5678,
      pids: [5678],
      ports: [bind(3000)],
      uid: -1,
    });
    const res = planStop(s, snap, [s]);
    if (!res.ok) throw new Error(res.reason);
    const tools: string[][] = [];
    const deps = (command: string): StopDeps => ({
      platform: 'win32',
      myUid: -1,
      verify: async () => new Map([[5678, { ...node, command }]]),
      run: async (file, args) => tools.push([file, ...args]),
    });
    expect(await executeStop(res.plan, {}, deps('java.exe'))).toMatchObject({ status: 'changed' });
    expect(tools).toEqual([]);
    expect(await executeStop(res.plan, {}, deps('node.exe'))).toEqual({ status: 'stopped' });
    expect(tools).toEqual([['taskkill', '/PID', '5678', '/T']]);
    expect(sameProcess(identityOf(node), { ...node, command: 'other.exe' })).toBe(false);
  });

  it('passes only real container ids to docker', () => {
    expect(isContainerId('abc123def4567890')).toBe(true);
    expect(isContainerId('a'.repeat(64))).toBe(true);
    for (const bad of ['', 'abc', '--rm', '-f', 'shop-db-1', 'ABC123DEF456', 'abc123def456; rm', '../x']) {
      expect(isContainerId(bad)).toBe(false);
    }
  });
});

describe('rule: restart only re-runs a command captured from that process, shown and confirmed first', () => {
  // Shown and confirmed: test/ui/app.test.tsx ("restart shows the exact command"). Exact argv reuse: test/integration/actions.test.ts.
  it('refuses a process whose command line is not the one that started it', async () => {
    const procs = [proc(70, 1, 'next-server (v15.0.0)', { cwd: '/projects/shop' })];
    const snap = snapshot(procs);
    const s = svc({ id: 'pid:70', name: 'next-server', pid: 70, pids: [70], ports: [bind(3000)], uid: ME });
    const res = await planRestart(s, snap, [s], { platform: 'darwin' });
    expect(res).toMatchObject({ ok: false, reason: expect.stringMatching(/renamed itself/) });
  });

  it('never re-runs a command that starts with sudo', async () => {
    const procs = [proc(71, 1, 'sudo node server.js', { cwd: '/projects/shop' })];
    const snap = snapshot(procs);
    const s = svc({
      id: 'pid:71',
      name: 'node server.js',
      pid: 71,
      pids: [71],
      ports: [bind(3000)],
      uid: ME,
    });
    const res = await planRestart(s, snap, [s], { platform: 'darwin' });
    expect(res).toMatchObject({ ok: false, reason: expect.stringMatching(/never runs sudo/) });
  });
});

describe('rule: fully local (no telemetry; network only for your localhost URLs and the opt-in update check)', () => {
  it('opens only localhost URLs', () => {
    expect(isLocalUrl('http://localhost:3000/')).toBe(true);
    expect(isLocalUrl('https://127.0.0.1:8443')).toBe(true);
    expect(isLocalUrl('http://[::1]:5173')).toBe(true);
    for (const u of [
      'https://example.com',
      'http://localhost.evil.com',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ]) {
      expect(isLocalUrl(u)).toBe(false);
    }
  });

  it('has no network code except the opt-in update check', () => {
    expect(offenders(/\bfetch\(/, ['update-check.ts'])).toEqual([]);
    expect(
      offenders(/from 'node:(https?|http2|dgram|dns|tls)'|require\(['"](https?|dgram|dns|tls)['"]\)/),
    ).toEqual([]);
    expect(offenders(/\b(createConnection|WebSocket|XMLHttpRequest)\b|\.connect\(/)).toEqual([]);
    // node:net is used only to test whether a local port can be bound.
    expect(offenders(/from 'node:net'/, ['actions/ports.ts'])).toEqual([]);
  });

  it('mentions no remote host except the npm registry, in the update check', () => {
    const hosts = sources().flatMap((s) =>
      [...code(s.text).matchAll(/https?:\/\/([^/'"`\s:$]+)/g)].map((m) => `${s.file}: ${m[1]}`),
    );
    const remote = hosts.filter((h) => !/: (localhost|127\.0\.0\.1|\[::1\])$/.test(h));
    expect(remote).toEqual(['update-check.ts: registry.npmjs.org']);
  });
});
