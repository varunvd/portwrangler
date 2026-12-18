import { endpointFor } from '../actions/url.js';
import { c, containerStatus, humanBytes, humanDuration, tildify, tildifyCommand } from '../format.js';
import type { Overview, Service } from '../services.js';
import type { ManagedEntry } from '../state.js';
import { groupTitle } from './text.js';

/** Services listening on `port`, most useful first (your own before read-only ones). */
export function servicesOnPort(o: Overview, port: number): Service[] {
  return o.services
    .filter((s) => s.ports.some((p) => p.port === port))
    .sort((a, b) => Number(b.actionable) - Number(a.actionable));
}

const label = (k: string) => c.gray(`  ${k.padEnd(9)} `);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Plain-language description of what is on a port, for `portwrangler 3000`. */
export function describeService(s: Service, port: number, o: Overview, managed?: ManagedEntry): string[] {
  const out: string[] = [];
  const group = o.groups.find((g) => g.services.includes(s));
  const where = group?.project ? ` in ${c.bold(groupTitle(group))}` : '';
  const others = s.ports.filter((p) => p.port !== port).map((p) => `:${p.port}`);
  const binding = s.ports.find((p) => p.port === port);
  const conns = binding?.activeConnections ?? 0;
  const ep = endpointFor(s, port);

  if (s.kind === 'container' && s.container) {
    const ct = s.container;
    const compose = ct.composeProject
      ? `, compose project ${c.bold(ct.composeProject)}${ct.composeService ? ` (service ${ct.composeService})` : ''}`
      : '';
    out.push(`${c.cyan(`:${port}`)} is used by Docker container ${c.bold(ct.name)} (${ct.image})${compose}`);
    out.push(`${label('status')}${containerStatus(ct.status, s.uptimeSec)}`);
    if (ct.composeWorkingDir) out.push(`${label('folder')}${tildify(ct.composeWorkingDir)}`);
  } else if (s.pid === undefined) {
    out.push(
      `${c.cyan(`:${port}`)} is used by a process PortWrangler cannot see (it belongs to another user or the system).`,
    );
    return out;
  } else {
    const owner = s.actionable ? '' : `, owned by ${s.user ?? `uid ${s.uid}`}`;
    out.push(`${c.cyan(`:${port}`)} is used by ${c.bold(s.name)} (pid ${s.pid})${owner}${where}`);
    if (s.cwd) out.push(`${label('folder')}${tildify(s.cwd)}`);
    if (s.uptimeSec !== undefined) {
      const by =
        s.launcher && s.launcher.pid !== s.pid ? ` by "${s.launcher.pretty}" (pid ${s.launcher.pid})` : '';
      out.push(`${label('started')}${humanDuration(s.uptimeSec)} ago${by}`);
    }
    if (s.command) out.push(`${label('command')}${tildifyCommand(s.command)}`);
    const stats = [
      s.memoryBytes !== undefined ? humanBytes(s.memoryBytes) : '',
      s.cpuPercent !== undefined ? `${s.cpuPercent}% CPU` : '',
    ].filter(Boolean);
    if (stats.length) out.push(`${label('memory')}${stats.join(' · ')}`);
  }
  out.push(`${label('address')}${c.cyan(ep.url)} · ${plural(conns, 'open connection')}`);
  if (others.length) out.push(`${label('also on')}${others.join(' ')}`);
  if (s.forgotten) out.push(c.yellow(`  ⚠ Probably forgotten: ${s.forgotten.reason}.`));
  if (!s.actionable) out.push(c.gray(`  Read-only. ${s.readOnlyReason ?? ''}`.trimEnd()));
  else if (s.supervisor) out.push(c.gray(`  Kept running by ${s.supervisor.kind} (${s.supervisor.label}).`));
  if (managed) out.push(c.gray(`  Started by PortWrangler. Logs: ${tildify(managed.logFile)}`));
  return out;
}
