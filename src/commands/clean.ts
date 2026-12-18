import {
  executeStop,
  executeStops,
  freedBytes,
  planStop,
  wouldFree,
  type StopPlan,
} from '../actions/stop.js';
import { canAsk } from '../cli/prompt.js';
import { c, humanBytes, humanDuration, truncate } from '../format.js';
import { groupTitle } from '../render/text.js';
import type { Service } from '../services.js';
import { defaultActions, loadView } from '../ui/actions.js';
import { portsCell } from '../ui/lines.js';
import { forgottenServices, type View } from '../ui/rows.js';

export interface CleanOptions {
  /** Stop every forgotten service without asking (scripts). */
  yes?: boolean;
  /** SIGKILL whatever ignores SIGTERM, without asking. */
  force?: boolean;
  dryRun?: boolean;
  json?: boolean;
  docker: boolean;
  idleHours: number;
}

const say = (l = '') => process.stdout.write(`${l}\n`);

function hoursText(h: number): string {
  return `${h} hour${h === 1 ? '' : 's'}`;
}

/** One line per forgotten service, for the non-interactive output. */
export function forgottenTable(items: Service[], view: View, width = 100): string[] {
  // What stopping each one frees, its launcher included, as `clean --yes` reports it.
  const frees = wouldFree(items, (s) => planStop(s, view.snapshot, view.overview.services));
  const total = frees.total;
  const out = [c.bold(`${items.length} probably forgotten${total ? ` · ${humanBytes(total)}` : ''}`)];
  for (const s of items) {
    const g = view.overview.groups.find((x) => x.services.includes(s));
    const where = g ? (g.project ? groupTitle(g) : g.name) : '';
    const name = truncate(s.name, 24).padEnd(24);
    const place = truncate(where, Math.max(10, width - 60)).padEnd(Math.max(10, width - 60));
    const mem = humanBytes(frees.each.get(s.id)).padStart(8);
    const up = (s.uptimeSec !== undefined ? humanDuration(s.uptimeSec) : '').padStart(8);
    out.push(`  ${c.cyan(portsCell(s).padEnd(11))} ${name} ${c.gray(place)} ${c.yellow(mem)} ${c.gray(up)}`);
  }
  return out;
}

/** `portwrangler clean --yes`: stops the given forgotten services, reporting one line each. Returns the exit code. */
export async function stopAllForgotten(items: Service[], view: View, force: boolean): Promise<number> {
  const plans: StopPlan[] = [];
  let refused = 0;
  for (const s of items) {
    const res = planStop(s, view.snapshot, view.overview.services);
    if (res.ok) plans.push(res.plan);
    else {
      refused++;
      say(c.yellow(`- skipped ${s.name}: ${res.reason}`));
    }
  }
  let outcomes = await executeStops(plans, (plan) => executeStop(plan, {}));
  const stuck = outcomes.filter((o) => o.result.status === 'still-running').map((o) => o.plan);
  if (stuck.length && force) {
    const retried = await executeStops(stuck, (plan) => executeStop(plan, { force: true, timeoutMs: 500 }));
    outcomes = [...outcomes.filter((o) => !stuck.includes(o.plan)), ...retried];
  }
  let failed = refused;
  for (const o of outcomes) {
    const name = o.plan.service.name;
    if (o.result.status === 'stopped') say(c.green(`✓ stopped ${name}`));
    else {
      failed++;
      if (o.result.status === 'still-running') {
        say(
          c.red(
            `✗ ${name} is still running${force ? ', even after SIGKILL' : '. Add --force to send SIGKILL'}.`,
          ),
        );
      } else say(c.red(`✗ ${name} was not stopped: ${o.result.reason}`));
    }
  }
  const stopped = outcomes.length - (failed - refused);
  const freed = freedBytes(outcomes);
  say(c.bold(`Stopped ${stopped} of ${items.length}${freed ? `, about ${humanBytes(freed)} freed` : ''}.`));
  return failed ? 1 : 0;
}

/**
 * `portwrangler clean`: shows what looks forgotten and stops what the user
 * picks. Without a terminal it only lists them, unless --yes is given.
 */
export async function cleanCommand(opts: CleanOptions): Promise<number> {
  const view = await loadView({ docker: opts.docker, idleHours: opts.idleHours });
  const items = forgottenServices(view);

  if (opts.json) {
    say(JSON.stringify({ schemaVersion: 1, idleHours: opts.idleHours, services: items }, null, 2));
    return 0;
  }
  if (items.length === 0) {
    say(
      `Nothing looks forgotten. A dev server or container counts as forgotten after ${hoursText(opts.idleHours)} with no open connections.`,
    );
    return 0;
  }
  if (opts.yes && !opts.dryRun) {
    for (const l of forgottenTable(items, view, process.stdout.columns || 100)) say(l);
    say();
    return stopAllForgotten(items, view, !!opts.force);
  }
  if (opts.dryRun || !canAsk()) {
    for (const l of forgottenTable(items, view, process.stdout.columns || 100)) say(l);
    if (!opts.dryRun) {
      say();
      say(
        c.gray(
          'Nothing was stopped. Run `portwrangler clean` in a terminal to pick, or add --yes to stop them all.',
        ),
      );
    }
    return 0;
  }

  const { mountClean } = await import('../ui/Clean.js');
  const base = defaultActions({ docker: opts.docker, idleHours: opts.idleHours });
  const app = mountClean({ view, actions: base, autoForce: !!opts.force });
  const summary = (await app.waitUntilExit()) as { failed?: number } | undefined;
  return summary?.failed ? 1 : 0;
}
