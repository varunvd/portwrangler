import { spawn } from 'node:child_process';
import { createWriteStream, readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { basename } from 'node:path';
import { canBind, guessPort, nextFreePort, type PortGuess } from '../actions/ports.js';
import { resolveExecutable, shellQuote, spawnDetached } from '../actions/restart.js';
import { planStop, stopSummary } from '../actions/stop.js';
import { canAsk, choose } from '../cli/prompt.js';
import { confirmAndStop } from '../cli/stop-flow.js';
import { isRunning } from '../discovery/alive.js';
import { processInfo } from '../discovery/index.js';
import { listenersOnPort, waitForPortFree } from '../discovery/port.js';
import { portsUnder } from '../discovery/ports-under.js';
import { c, tildify } from '../format.js';
import { ProjectDetector } from '../project.js';
import { describeService, servicesOnPort } from '../render/port.js';
import { isPrivilegeEscalation } from '../safety.js';
import { addManaged, logFileFor, removeManaged } from '../state.js';
import { loadView } from '../ui/actions.js';

export type OnBusy = 'ask' | 'next' | 'stop' | 'fail';

export interface RunOptions {
  /** The port the command uses, when PortWrangler cannot tell. */
  port?: number;
  detach?: boolean;
  onBusy?: OnBusy;
  yes?: boolean;
  force?: boolean;
  name?: string;
  /** Folder to run in (default: the current one). */
  cwd?: string;
  docker: boolean;
  idleHours: number;
}

const say = (l = '') => process.stdout.write(`${l}\n`);
const note = (l: string) => process.stderr.write(`${c.cyan('[portwrangler]')} ${l}\n`);
const urls = (ports: number[]) => ports.map((p) => `http://localhost:${p}`).join(' ');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type BusyOutcome =
  | { kind: 'cancel' }
  | { kind: 'freed' }
  | { kind: 'moved'; argv: string[]; env: Record<string, string>; port: number };

/** True when something listens on `port`, or it cannot be bound (a process PortWrangler cannot see). */
async function portBusy(port: number): Promise<boolean> {
  const listeners = await listenersOnPort(port).catch(() => []);
  return listeners.length > 0 || !(await canBind(port));
}

/** What to do when the port is taken: explain who has it, then stop it, move, or give up. */
async function handleBusy(guess: PortGuess, argv: string[], opts: RunOptions): Promise<BusyOutcome> {
  const view = await loadView({ docker: opts.docker, idleHours: opts.idleHours });
  const users = servicesOnPort(view.overview, guess.port);
  say(c.yellow(`:${guess.port} is already in use, and "${shellQuote(argv)}" would use it (${guess.why}).`));
  say();
  for (const s of users) for (const line of describeService(s, guess.port, view.overview)) say(line);
  if (users.length === 0)
    say('  It is used by a process PortWrangler cannot see (another user or the system).');

  const plans = users.map((s) => planStop(s, view.snapshot, view.overview.services));
  const stoppable = users.length > 0 && plans.every((p) => p.ok);
  for (const p of plans) if (p.ok) say(c.gray(`  ${stopSummary(p.plan)}`));
  const taken = new Set(view.snapshot.listeners.map((l) => l.port));
  const next = guess.retarget ? await nextFreePort(guess.port, taken) : null;

  let action: OnBusy = opts.onBusy ?? 'ask';
  let confirmed = !!opts.yes;
  if (action === 'ask' && !canAsk()) action = 'fail';
  if (action === 'ask') {
    const choices: Record<string, string> = {};
    if (stoppable) choices.s = 'stop it and start here';
    if (next) choices.n = `start on :${next} instead`;
    choices.q = 'cancel';
    say();
    const key = await choose(choices);
    if (key === 's') {
      action = 'stop';
      // Choosing "stop it" is the confirmation: what it stops is listed just above.
      confirmed = true;
    } else if (key === 'n') action = 'next';
    else {
      say('Nothing was started.');
      return { kind: 'cancel' };
    }
  }
  if (action === 'fail') {
    say(
      c.yellow(
        `Nothing was started. Free :${guess.port} first, or run again with --on-busy next or --on-busy stop.`,
      ),
    );
    return { kind: 'cancel' };
  }
  if (action === 'next') {
    if (!guess.retarget) {
      say(
        c.yellow(
          `Nothing was started: PortWrangler does not know how to start this command on another port (its port comes from ${guess.why}).`,
        ),
      );
      return { kind: 'cancel' };
    }
    if (!next) {
      say(c.yellow(`Nothing was started: no free port found above :${guess.port}.`));
      return { kind: 'cancel' };
    }
    const moved = guess.retarget(next);
    const envText = Object.entries(moved.env)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    say(
      c.green(
        `Starting on :${next} instead: ${shellQuote(moved.argv)}${envText ? ` (with ${envText})` : ''}`,
      ),
    );
    return { kind: 'moved', argv: moved.argv, env: moved.env, port: next };
  }
  // action === 'stop'
  if (!stoppable) {
    const refusal = plans.find((p) => !p.ok);
    say(c.yellow(`Nothing was started: PortWrangler will not stop what uses :${guess.port}.`));
    if (refusal && !refusal.ok) say(`  ${refusal.reason}${refusal.hint ? `\n  ${refusal.hint}` : ''}`);
    return { kind: 'cancel' };
  }
  for (const s of users) {
    const r = await confirmAndStop(s, view.snapshot, view.overview.services, {
      showPlan: false,
      ...(confirmed ? { yes: true } : {}),
      ...(opts.force ? { force: true } : {}),
    });
    if (r !== 'stopped') {
      say('Nothing was started.');
      return { kind: 'cancel' };
    }
  }
  if (!(await waitForPortFree(guess.port, 10_000))) {
    say(c.red(`:${guess.port} is still in use after stopping; nothing was started.`));
    return { kind: 'cancel' };
  }
  return { kind: 'freed' };
}

/** A command about to start. */
interface Launch {
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  logFile: string;
  header: string;
  name: string;
  /** Where PortWrangler expects it to listen, if it could tell. */
  port: number | undefined;
}

/** Records a started command so the list can show its logs and restart it. */
async function remember(pid: number, l: Launch): Promise<void> {
  const info = (await processInfo([pid]).catch(() => null))?.get(pid);
  if (!info) return;
  addManaged(
    {
      pid,
      startedAt: info.startedAt,
      argv: l.argv,
      cwd: l.cwd,
      logFile: l.logFile,
      name: l.name,
      createdAt: Date.now(),
    },
    (e) => isRunning(e.pid),
  );
}

/** Says where the command listens, once it does (checked every second for 90 seconds). */
async function announcePorts(pid: number, done: () => boolean, logFile: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && !done()) {
    const ports = await portsUnder(pid).catch(() => []);
    if (ports.length && !done()) {
      note(`listening on ${urls(ports)} · logs: ${tildify(logFile)}`);
      return;
    }
    await sleep(1000);
  }
}

function exitCodeOf(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  return signal ? 128 + (constants.signals[signal] ?? 0) : 1;
}

/** Runs the command here: its output goes to the terminal and to its log file. Returns its exit code. */
async function runForeground(l: Launch): Promise<number> {
  const log = createWriteStream(l.logFile, { flags: 'a', mode: 0o600 });
  log.write(l.header);
  // The command now writes into a pipe; keep its colours when PortWrangler runs in a terminal.
  const color = process.stdout.isTTY && l.env.NO_COLOR === undefined && l.env.FORCE_COLOR === undefined;
  const child = spawn(l.argv[0]!, l.argv.slice(1), {
    cwd: l.cwd,
    env: color ? { ...l.env, FORCE_COLOR: '1' } : l.env,
    stdio: ['inherit', 'pipe', 'pipe'],
  });
  const started = await new Promise<boolean>((resolve) => {
    child.once('spawn', () => resolve(true));
    child.once('error', (err) => {
      say(c.red(`Could not start ${l.argv[0]}: ${err.message}`));
      resolve(false);
    });
  });
  if (!started) {
    await new Promise((r) => log.end(r));
    return 127;
  }
  child.stdout!.on('data', (d: Buffer) => {
    process.stdout.write(d);
    log.write(d);
  });
  child.stderr!.on('data', (d: Buffer) => {
    process.stderr.write(d);
    log.write(d);
  });
  const pid = child.pid!;
  await remember(pid, l);

  // Ctrl+C reaches the command as well (same process group), so the first one is left to it.
  // A second one sends SIGTERM and a third SIGKILL. Once the command has exited, Ctrl+C
  // stops waiting for output from anything it left behind.
  const state = { interrupts: 0, exitCode: null as number | null };
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => (finish = resolve));
  let grace: NodeJS.Timeout | undefined;
  const onInt = () => {
    state.interrupts++;
    if (state.exitCode !== null) finish();
    else if (state.interrupts === 2) child.kill('SIGTERM');
    else if (state.interrupts >= 3) child.kill('SIGKILL');
  };
  const onTerm = () => child.kill('SIGTERM');
  const onHup = () => child.kill('SIGHUP');
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  process.on('SIGHUP', onHup);
  child.once('exit', (code, signal) => {
    state.exitCode = exitCodeOf(code, signal);
    // After Ctrl+C, wait only briefly for leftover processes that still hold the output.
    if (state.interrupts > 0) grace = setTimeout(finish, 2000);
  });
  child.once('close', (code, signal) => {
    state.exitCode ??= exitCodeOf(code, signal);
    finish();
  });
  void announcePorts(pid, () => state.exitCode !== null, l.logFile);

  await finished;
  clearTimeout(grace);
  // The terminal echoed "^C"; end that line, so the shell's prompt does not start after it.
  if (state.interrupts > 0 && process.stdout.isTTY) process.stdout.write('\n');
  process.off('SIGINT', onInt);
  process.off('SIGTERM', onTerm);
  process.off('SIGHUP', onHup);
  child.stdout!.destroy();
  child.stderr!.destroy();
  removeManaged(pid);
  await new Promise((r) => log.end(r));
  return state.exitCode ?? 1;
}

/** Starts the command in the background, waits until it listens, and returns. */
async function runDetached(l: Launch): Promise<number> {
  let pid: number;
  try {
    pid = await spawnDetached(l.argv, l.cwd, l.env, l.logFile, l.header);
  } catch (err) {
    say(c.red(`Could not start ${l.argv[0]}: ${err instanceof Error ? err.message : String(err)}`));
    return 127;
  }
  await remember(pid, l);
  say(`Started ${c.bold(shellQuote(l.argv))} in the background (pid ${pid}).`);
  const deadline = Date.now() + (l.port !== undefined ? 30_000 : 10_000);
  let ports: number[] = [];
  while (Date.now() < deadline) {
    if (!isRunning(pid)) {
      removeManaged(pid);
      say(c.red('It exited. The end of its output:'));
      const tail = readFileSync(l.logFile, 'utf8').split('\n').slice(-15).join('\n');
      say(c.gray(tail.trimEnd()));
      return 1;
    }
    ports = await portsUnder(pid).catch(() => []);
    if (ports.length) break;
    await sleep(500);
  }
  if (ports.length) say(c.green(`Listening on ${urls(ports)}`));
  else if (l.port !== undefined) say(c.yellow(`Not listening on :${l.port} yet; it may still be starting.`));
  else say(c.yellow('Not listening on any port yet.'));
  say(`Logs: ${tildify(l.logFile)}`);
  say(c.gray('In portwrangler, select it and press l for its logs, r to restart or k to stop it.'));
  return 0;
}

/** `portwrangler run -- <command>`: checks the port first, then runs the command and remembers it. */
export async function runCommand(argv: string[], opts: RunOptions): Promise<number> {
  if (process.platform === 'win32') {
    say('portwrangler run is not available on Windows yet.');
    return 1;
  }
  if (argv.length === 0) {
    say('Nothing to run. Example: portwrangler run -- npm run dev');
    return 1;
  }
  if (isPrivilegeEscalation(argv)) {
    say(`PortWrangler never runs commands with ${argv[0]}. Run it yourself if you need to.`);
    return 1;
  }
  const cwd = opts.cwd ?? process.cwd();
  if (!resolveExecutable(argv[0]!, cwd)) {
    say(c.red(`"${argv[0]}" was not found in ${tildify(cwd)} or on your PATH.`));
    return 127;
  }

  let guess = guessPort(argv, cwd);
  if (opts.port !== undefined && guess?.port !== opts.port) {
    // The user said which port; PortWrangler cannot tell how to move it elsewhere.
    guess = { port: opts.port, source: 'flag', why: `--port ${opts.port}` };
  }
  let command = argv;
  let extraEnv: Record<string, string> = {};
  let port = guess?.port;
  if (guess && (await portBusy(guess.port))) {
    const outcome = await handleBusy(guess, argv, opts);
    if (outcome.kind === 'cancel') return 1;
    if (outcome.kind === 'moved') {
      command = outcome.argv;
      extraEnv = outcome.env;
      port = outcome.port;
    }
  }

  const project = await new ProjectDetector().detect(cwd);
  const name = opts.name ?? `${project?.name ?? basename(cwd)}-${port ?? 'run'}`;
  const launch: Launch = {
    argv: command,
    cwd,
    env: { ...process.env, ...extraEnv },
    logFile: logFileFor(name),
    header: `\n--- ${new Date().toISOString()} portwrangler run: ${shellQuote(command)} (in ${cwd}) ---\n`,
    name,
    port,
  };
  return opts.detach ? runDetached(launch) : runForeground(launch);
}
