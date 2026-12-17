import { executeStop, planStop, type StopDeps } from '../actions/stop.js';
import { c, humanBytes } from '../format.js';
import type { Service } from '../services.js';
import type { Snapshot } from '../types.js';
import { canAsk, confirm, type Io } from './prompt.js';

export interface StopFlowOptions {
  /** Skip the question (scripts). */
  yes?: boolean;
  /** Print what will stop (default true). Off when the caller has shown it already. */
  showPlan?: boolean;
  /** Send SIGKILL to whatever ignores SIGTERM, without asking. */
  force?: boolean;
  io?: Io;
  deps?: StopDeps;
  /** How long to wait after SIGTERM (default 5 s). */
  timeoutMs?: number;
  print?: (line: string) => void;
}

export type StopFlowResult = 'stopped' | 'declined' | 'refused' | 'still-running' | 'failed';

/**
 * The plain-terminal version of "kill": explains what would stop, asks (unless
 * --yes), stops with SIGTERM, and asks again (unless --force) before SIGKILL.
 */
export async function confirmAndStop(
  svc: Service,
  snapshot: Snapshot,
  all: Service[],
  opts: StopFlowOptions = {},
): Promise<StopFlowResult> {
  const print = opts.print ?? ((l: string) => process.stdout.write(`${l}\n`));
  const io = opts.io;
  const res = planStop(svc, snapshot, all);
  if (!res.ok) {
    print(c.yellow(`Not stopped. ${res.reason}`));
    if (res.hint) print(res.hint);
    return 'refused';
  }
  const plan = res.plan;
  if (opts.showPlan !== false) {
    print(c.bold(plan.title));
    for (const d of plan.details) print(`  ${d}`);
  }
  if (!opts.yes) {
    if (!canAsk(io)) {
      print(c.yellow('Not stopped: there is no terminal to ask in. Add --yes to stop it without asking.'));
      return 'declined';
    }
    if (!(await confirm('Stop it?', io))) {
      print('Nothing was stopped.');
      return 'declined';
    }
  }
  const timeoutMs = opts.timeoutMs ?? 5000;
  let result = await executeStop(plan, { timeoutMs }, opts.deps);
  if (result.status === 'still-running') {
    const n = result.remaining.length;
    print(
      c.yellow(
        `${n === 1 ? '1 process is' : `${n} processes are`} still running ${Math.round(timeoutMs / 1000)} seconds after SIGTERM.`,
      ),
    );
    let force = !!opts.force;
    if (!force && canAsk(io)) force = await confirm('Force-stop them with SIGKILL (no clean-up)?', io);
    if (!force) {
      print(opts.yes ? 'Left running. Add --force to send SIGKILL.' : 'Left running.');
      return 'still-running';
    }
    result = await executeStop(plan, { force: true, timeoutMs: 500 }, opts.deps);
  }
  switch (result.status) {
    case 'stopped':
      print(
        c.green(
          `Stopped ${svc.name}${plan.freesBytes ? `, about ${humanBytes(plan.freesBytes)} freed` : ''}.`,
        ),
      );
      return 'stopped';
    case 'still-running':
      print(c.red(`${svc.name} is still running, even after SIGKILL.`));
      return 'still-running';
    default:
      print(c.red(`${svc.name} was not stopped: ${result.reason}`));
      return 'failed';
  }
}
