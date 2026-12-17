import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { StopDeps } from '../../src/actions/stop.js';
import { choose, confirm, type Io } from '../../src/cli/prompt.js';
import { confirmAndStop } from '../../src/cli/stop-flow.js';
import { ME, machine } from '../helpers/fakes.js';

/** A terminal that "types" the given keys, one at a time, as they are asked for. */
function terminal(keys: string[] = [], tty = true): Io & { text: () => string } {
  const input = Object.assign(new PassThrough(), { isTTY: tty, isRaw: false, setRawMode: () => input });
  let out = '';
  const output = Object.assign(new PassThrough(), { isTTY: tty });
  output.on('data', (d: Buffer) => {
    out += d.toString();
    // Answer each question once it is printed.
    if (/(\[y\/N\] |\] \w[\w :]*\s{2})$/.test(out) && keys.length)
      setTimeout(() => input.write(keys.shift()!), 5);
  });
  return {
    input: input as unknown as NodeJS.ReadStream,
    output: output as unknown as NodeJS.WriteStream,
    text: () => out,
  };
}

/** Processes 4000 and 4100 (npm run dev and next dev); they end on SIGTERM unless stubborn. */
function fakeOs(stubborn: number[] = []) {
  const { snap } = machine();
  const alive = new Set([4000, 4100]);
  const signals: string[] = [];
  const deps: StopDeps = {
    platform: 'darwin',
    myUid: ME,
    verify: async (pids) => new Map(pids.filter((p) => alive.has(p)).map((p) => [p, snap.processes.get(p)!])),
    signal: (pid, sig) => {
      signals.push(`${sig} ${pid}`);
      if (sig === 'SIGKILL' || !stubborn.includes(pid)) alive.delete(pid);
    },
    isAlive: (pid) => alive.has(pid),
  };
  return { deps, signals, alive };
}

function setup(keys: string[], opts: { tty?: boolean; stubborn?: number[] } = {}) {
  const { services, snap } = machine();
  const io = terminal(keys, opts.tty ?? true);
  const os = fakeOs(opts.stubborn);
  const lines: string[] = [];
  const run = (id: string, extra: { yes?: boolean; force?: boolean } = {}) =>
    confirmAndStop(
      services.find((s) => s.id === id)!,
      snap,
      services,
      {
        io,
        deps: os.deps,
        timeoutMs: 200,
        print: (l) => lines.push(l),
        ...extra,
      },
    );
  return { run, os, io, lines };
}

describe('prompts', () => {
  it('confirm is yes only for y', async () => {
    expect(await confirm('Go?', terminal(['y']))).toBe(true);
    expect(await confirm('Go?', terminal(['n']))).toBe(false);
    expect(await confirm('Go?', terminal(['\r']))).toBe(false);
  });

  it('choose waits for one of its keys; Escape cancels', async () => {
    const io = terminal();
    const typing = (async () => {
      for (const k of ['x', 'n']) {
        await new Promise((r) => setTimeout(r, 20));
        (io.input as unknown as PassThrough).write(k);
      }
    })();
    expect(await choose({ s: 'stop it', n: 'next port', q: 'cancel' }, io)).toBe('n');
    await typing;
    expect(io.text()).toContain('[s] stop it   [n] next port   [q] cancel  → next port');
    expect(await choose({ s: 'stop it', q: 'cancel' }, terminal(['\x1b']))).toBeNull();
  });
});

describe('confirmAndStop', () => {
  it('shows what will stop and stops only after y', async () => {
    const { run, os, lines, io } = setup(['y']);
    expect(await run('pid:4100')).toBe('stopped');
    expect(lines[0]).toBe('Stop next dev on :3000 (pid 4100)');
    expect(lines).toContain('  It was started by "npm run dev" (pid 4000), which stops too.');
    expect(io.text()).toContain('Stop it? [y/N] yes');
    expect(os.signals).toEqual(['SIGTERM 4000', 'SIGTERM 4100']);
    expect(lines.at(-1)).toBe('Stopped next dev, about 100 MB freed.');
  });

  it('stops nothing when the answer is no', async () => {
    const { run, os, lines } = setup(['n']);
    expect(await run('pid:4100')).toBe('declined');
    expect(os.signals).toEqual([]);
    expect(lines.at(-1)).toBe('Nothing was stopped.');
  });

  it('without a terminal, stops nothing unless --yes', async () => {
    const a = setup([], { tty: false });
    expect(await a.run('pid:4100')).toBe('declined');
    expect(a.os.signals).toEqual([]);
    expect(a.lines.at(-1)).toContain('Add --yes');
    const b = setup([], { tty: false });
    expect(await b.run('pid:4100', { yes: true })).toBe('stopped');
    expect(b.os.signals).toHaveLength(2);
  });

  it('asks again before SIGKILL, or leaves it running', async () => {
    const a = setup(['y', 'y'], { stubborn: [4100] });
    expect(await a.run('pid:4100')).toBe('stopped');
    expect(a.lines).toContain('1 process is still running 0 seconds after SIGTERM.');
    expect(a.io.text()).toContain('Force-stop them with SIGKILL (no clean-up)? [y/N] yes');
    expect(a.os.signals).toContain('SIGKILL 4100');

    const b = setup(['y', 'n'], { stubborn: [4100] });
    expect(await b.run('pid:4100')).toBe('still-running');
    expect(b.os.signals).not.toContain('SIGKILL 4100');
    expect(b.os.alive.has(4100)).toBe(true);
  });

  it('with --yes, sends SIGKILL only with --force', async () => {
    const a = setup([], { tty: false, stubborn: [4100] });
    expect(await a.run('pid:4100', { yes: true })).toBe('still-running');
    expect(a.lines.at(-1)).toBe('Left running. Add --force to send SIGKILL.');
    const b = setup([], { tty: false, stubborn: [4100] });
    expect(await b.run('pid:4100', { yes: true, force: true })).toBe('stopped');
    expect(b.os.signals).toContain('SIGKILL 4100');
  });

  it('refuses supervised and read-only services, even with --yes', async () => {
    const a = setup([], { tty: false });
    expect(await a.run('pid:6000', { yes: true })).toBe('refused');
    expect(a.lines).toContain('To stop it for good, run: brew services stop redis');
    expect(await a.run('pid:22', { yes: true, force: true })).toBe('refused');
    expect(a.os.signals).toEqual([]);
  });
});
