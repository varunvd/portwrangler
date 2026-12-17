import { openInBrowser } from '../actions/open.js';
import { copyToClipboard } from '../actions/clipboard.js';
import { endpointFor } from '../actions/url.js';
import { canAsk, choose } from '../cli/prompt.js';
import { confirmAndStop } from '../cli/stop-flow.js';
import { c } from '../format.js';
import { describeService, servicesOnPort } from '../render/port.js';
import { loadView } from '../ui/actions.js';

export interface PortOptions {
  json?: boolean;
  kill?: boolean;
  open?: boolean;
  yes?: boolean;
  force?: boolean;
  docker: boolean;
  idleHours: number;
}

const say = (l = '') => process.stdout.write(`${l}\n`);

/** Parses "3000" or ":3000". */
export function parsePortArg(v: string): number | null {
  const m = /^:?(\d{1,5})$/.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 65535 ? n : null;
}

/**
 * `portwrangler 3000`: what is on the port, in plain language, then one key to
 * open, kill or copy. Exit code 0 when something listens (or was stopped), 1
 * when the port is free (0 with --kill: the port is free, which was the goal).
 */
export async function portCommand(port: number, opts: PortOptions): Promise<number> {
  const view = await loadView({ docker: opts.docker, idleHours: opts.idleHours });
  const found = servicesOnPort(view.overview, port);

  if (opts.json) {
    say(JSON.stringify({ schemaVersion: 1, port, free: found.length === 0, services: found }, null, 2));
    return found.length ? 0 : 1;
  }
  if (found.length === 0) {
    say(`${c.cyan(`:${port}`)} is free. Nothing is listening on it.`);
    return opts.kill ? 0 : 1;
  }
  found.forEach((s, i) => {
    if (i) say();
    for (const line of describeService(s, port, view.overview, view.managed.get(s.id))) say(line);
  });
  const target = found[0]!;
  const ep = endpointFor(target, port);

  if (opts.kill) {
    say();
    const res = await confirmAndStop(target, view.snapshot, view.overview.services, {
      ...(opts.yes ? { yes: true } : {}),
      ...(opts.force ? { force: true } : {}),
    });
    return res === 'stopped' ? 0 : 1;
  }
  if (opts.open) return openUrl(ep.url, ep.web, target.name);
  if (!canAsk()) return 0;

  say();
  const choices: Record<string, string> = {};
  if (ep.web) choices.o = 'open';
  if (target.actionable && target.pid !== undefined) choices.k = 'kill';
  if (target.kind === 'container') choices.k = 'stop';
  choices.c = 'copy URL';
  choices.q = 'quit';
  const key = await choose(choices);
  if (key === 'o') return openUrl(ep.url, ep.web, target.name);
  if (key === 'c') {
    const how = await copyToClipboard(ep.url);
    say(c.green(`Copied ${ep.url}${how.startsWith('terminal') ? ' (through the terminal)' : ''}`));
    return 0;
  }
  if (key === 'k') {
    const res = await confirmAndStop(target, view.snapshot, view.overview.services, {
      ...(opts.force ? { force: true } : {}),
    });
    return res === 'stopped' || res === 'declined' ? 0 : 1;
  }
  return 0;
}

async function openUrl(url: string, web: boolean, name: string): Promise<number> {
  if (!web) {
    say(c.yellow(`${name} is not a web server, so there is nothing to open. Its address is ${url}.`));
    return 1;
  }
  try {
    await openInBrowser(url);
    say(c.green(`Opened ${url}`));
    return 0;
  } catch (err) {
    say(c.red(err instanceof Error ? err.message : String(err)));
    return 1;
  }
}
