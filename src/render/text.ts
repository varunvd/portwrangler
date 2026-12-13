import { c, humanBytes, humanDuration, tildify, truncate } from '../format.js';
import type { Group, Overview, Service } from '../services.js';

export function groupTitle(g: Group): string {
  const p = g.project;
  if (!p) return g.name;
  const name = p.workspace ? `${p.workspace} › ${p.name}` : p.name;
  return p.branch ? `${name} (${p.branch})` : name;
}

export function portsLabel(s: Service): string {
  return s.ports.map((p) => `:${p.port}`).join(' ');
}

function serviceLine(s: Service, width: number): string {
  const ports = portsLabel(s).padEnd(13);
  const meta: string[] = [];
  if (s.pid) meta.push(`pid ${s.pid}`);
  if (s.memoryBytes !== undefined) meta.push(humanBytes(s.memoryBytes));
  if (s.uptimeSec !== undefined) meta.push(humanDuration(s.uptimeSec));
  const metaText = meta.join('  ');
  const nameWidth = Math.max(16, width - 4 - 13 - metaText.length - 3);
  let line = `  ${c.cyan(ports)} ${truncate(s.name, nameWidth).padEnd(nameWidth)}  ${c.gray(metaText)}`;
  if (s.forgotten) line += `\n  ${' '.repeat(13)} ${c.yellow(`⚠ probably forgotten: ${s.forgotten.reason}`)}`;
  if (!s.actionable) line += `\n  ${' '.repeat(13)} ${c.gray('read-only')}`;
  return line;
}

/** Plain-text grouped listing for `portwrangler list`. */
export function renderOverview(o: Overview, opts: { all?: boolean; width?: number } = {}): string {
  const width = Math.max(60, Math.min(opts.width ?? process.stdout.columns ?? 100, 140));
  const out: string[] = [];
  const shown = o.groups.filter((g) => opts.all || !g.hiddenByDefault);
  for (const g of shown) {
    const where = g.project ? c.gray(`  ${tildify(g.project.root)}`) : '';
    const mem = g.memoryBytes ? c.gray(`  ${humanBytes(g.memoryBytes)}`) : '';
    out.push(`${c.bold(groupTitle(g))}${where}${mem}`);
    for (const s of g.services) out.push(serviceLine(s, width));
    out.push('');
  }
  if (shown.length === 0) out.push('Nothing is listening on any port you can manage.', '');
  const hidden = o.groups.filter((g) => g.hiddenByDefault && !opts.all);
  const hiddenCount = hidden.reduce((n, g) => n + g.services.length, 0);
  if (hiddenCount)
    out.push(c.gray(`${hiddenCount} more from desktop apps and the system. Show them with --all.`));
  for (const w of o.warnings) out.push(c.yellow(`note: ${w}`));
  return out.join('\n').replace(/\n+$/, '') + '\n';
}
