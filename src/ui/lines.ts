import { endpointFor } from '../actions/url.js';
import { containerStatus, humanBytes, humanDuration, tildify, tildifyCommand, truncate } from '../format.js';
import { groupTitle } from '../render/text.js';
import type { Group, Service } from '../services.js';
import type { ManagedEntry } from '../state.js';

/** A piece of a screen line with one style. Kept free of Ink so it can be tested as text. */
export interface Seg {
  text: string;
  color?: 'cyan' | 'gray' | 'yellow' | 'red' | 'green' | 'magenta' | 'blue';
  bold?: boolean;
}
export type Line = Seg[];

export function lineText(line: Line): string {
  return line.map((s) => s.text).join('');
}

const gray = (text: string): Seg => ({ text, color: 'gray' });

/** Cuts a line to `width` columns, then pads it so a highlight spans the whole row. */
export function fitLine(line: Line, width: number): Line {
  const out: Line = [];
  let used = 0;
  for (const seg of line) {
    if (used >= width) break;
    const room = width - used;
    const text = seg.text.length > room ? truncate(seg.text, room) : seg.text;
    out.push({ ...seg, text });
    used += text.length;
  }
  if (used < width) out.push({ text: ' '.repeat(width - used) });
  return out;
}

const PORTS_WIDTH = 12;

/** ":3000", ":3000 :3001", or ":3000 +3" when they do not fit. */
export function portsCell(s: Service, width = PORTS_WIDTH): string {
  const all = s.ports.map((p) => `:${p.port}`);
  let text = all.join(' ');
  for (let shown = all.length - 1; text.length > width && shown >= 1; shown--) {
    text = `${all.slice(0, shown).join(' ')} +${all.length - shown}`;
  }
  return text;
}

function badgeFor(s: Service, managed: boolean): Seg | null {
  if (s.forgotten) return { text: '⚠ forgotten', color: 'yellow' };
  if (!s.actionable) return gray('read-only');
  if (s.supervisor) return gray(s.supervisor.kind);
  if (managed) return { text: 'logs', color: 'cyan' };
  return null;
}

export interface ServiceLineOptions {
  selected: boolean;
  managed: boolean;
  /** In the flat list, the project name follows the service name. */
  groupLabel?: string;
}

/** One service row: marker, ports, name, badge and pid / memory / uptime on the right. */
export function serviceLine(s: Service, width: number, o: ServiceLineOptions): Line {
  const meta: string[] = [];
  if (width >= 72) meta.push((s.pid !== undefined ? `pid ${s.pid}` : '').padStart(10));
  meta.push(humanBytes(s.memoryBytes).padStart(7));
  meta.push((s.uptimeSec !== undefined ? humanDuration(s.uptimeSec) : '').padStart(8));
  const metaText = `${meta.join(' ')} `;
  const badge = badgeFor(s, o.managed);
  const head = `${o.selected ? '›' : ' '} ${portsCell(s).padEnd(PORTS_WIDTH)} `;
  const label = o.groupLabel ? `  ${o.groupLabel}` : '';
  const room = Math.max(8, width - head.length - metaText.length - (badge ? badge.text.length + 2 : 0));
  // Keep at least one space between the name and what follows it.
  const name = truncate(s.name, room - 1);
  const extra = truncate(label, Math.max(0, room - 1 - name.length));
  const gap = ' '.repeat(room - name.length - extra.length);
  const line: Line = [
    { text: head.slice(0, 2), color: 'cyan', bold: true },
    { text: head.slice(2), color: 'cyan' },
    { text: name, bold: o.selected },
    gray(extra),
    { text: gap },
  ];
  if (badge) line.push(badge, { text: '  ' });
  line.push(gray(metaText));
  return fitLine(line, width);
}

/** A group header: "shop-frontend (main)  ~/code/shop-frontend", memory on the right. */
export function groupLine(g: Group, count: number, width: number, memoryBytes = g.memoryBytes): Line {
  const title = groupTitle(g);
  const where = g.project ? `  ${tildify(g.project.root)}` : '';
  const right = `${count === 1 ? '1 service' : `${count} services`}${memoryBytes ? `  ${humanBytes(memoryBytes)}` : ''} `;
  const room = Math.max(4, width - right.length - 1);
  const t = truncate(title, room);
  const w = truncate(where, Math.max(0, room - t.length));
  return fitLine(
    [
      { text: t, bold: true, color: g.kind === 'project' ? 'magenta' : 'blue' },
      gray(w),
      { text: ' '.repeat(Math.max(1, width - t.length - w.length - right.length)) },
      gray(right),
    ],
    width,
  );
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Three lines about the selected service, shown under the list. */
export function detailLines(s: Service, width: number, managed?: ManagedEntry): Line[] {
  const lines: Line[] = [];
  const urls = s.ports.map((p) => endpointFor(s, p.port).url).join('  ');
  const conns = s.ports.reduce((n, p) => n + p.activeConnections, 0);
  if (s.kind === 'container' && s.container) {
    const c = s.container;
    lines.push([
      { text: s.name, bold: true },
      gray(`  container ${c.name} · ${c.image} · ${containerStatus(c.status, s.uptimeSec)}`),
    ]);
    lines.push([
      { text: urls, color: 'cyan' },
      gray(`  ·  ${plural(conns, 'open connection')}`),
      ...(c.composeProject
        ? [
            gray(
              `  ·  compose project ${c.composeProject}${c.composeService ? `, service ${c.composeService}` : ''}`,
            ),
          ]
        : []),
    ]);
  } else {
    const where = s.cwd ? `  ·  ${tildify(s.cwd)}` : '';
    lines.push([
      { text: s.name, bold: true },
      gray(`${s.pid !== undefined ? `  pid ${s.pid}` : ''}${s.user ? ` · ${s.user}` : ''}${where}`),
    ]);
    const stats = [
      s.memoryBytes !== undefined ? humanBytes(s.memoryBytes) : '',
      s.cpuPercent !== undefined ? `${s.cpuPercent}% CPU` : '',
      s.uptimeSec !== undefined ? `up ${humanDuration(s.uptimeSec)}` : '',
      plural(conns, 'open connection'),
    ].filter(Boolean);
    lines.push([{ text: urls, color: 'cyan' }, gray(`  ·  ${stats.join(' · ')}`)]);
  }

  // The most useful note, in order: forgotten, read-only, supervised, started together, started by PortWrangler.
  if (s.forgotten) {
    lines.push([{ text: `⚠ Probably forgotten: ${s.forgotten.reason}.`, color: 'yellow' }]);
  } else if (!s.actionable) {
    lines.push([gray(`Read-only. ${s.readOnlyReason ?? ''}`)]);
  } else if (s.supervisor) {
    lines.push([gray(`Kept running by ${s.supervisor.kind} (${s.supervisor.label}).`)]);
  } else if (managed) {
    lines.push([{ text: `Started by PortWrangler. Logs: ${tildify(managed.logFile)}`, color: 'cyan' }]);
  } else if (s.launcher && s.launcher.pid !== s.pid) {
    const shared = s.launcher.sharedWith.length
      ? `, together with ${plural(s.launcher.sharedWith.length, 'other service')}`
      : '';
    lines.push([gray(`Started by "${s.launcher.pretty}" (pid ${s.launcher.pid})${shared}.`)]);
  } else if (s.command) {
    lines.push([gray(`$ ${tildifyCommand(s.command)}`)]);
  }
  while (lines.length < 3) lines.push([]);
  return lines.slice(0, 3).map((l) => fitLine(l, width));
}
