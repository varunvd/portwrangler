import { planStop, wouldFree } from '../actions/stop.js';
import type { Group, Overview, Service } from '../services.js';
import type { ManagedEntry } from '../state.js';
import type { Snapshot } from '../types.js';

/** Everything the screen shows, from one refresh. */
export interface View {
  snapshot: Snapshot;
  overview: Overview;
  /** Services PortWrangler started itself (with `run` or a restart), by service id. */
  managed: Map<string, ManagedEntry>;
}

/** Matches services to the processes PortWrangler started (same pid and start time). */
export function managedIndex(
  services: Service[],
  snapshot: Snapshot,
  entries: ManagedEntry[],
): Map<string, ManagedEntry> {
  const byPid = new Map(entries.map((e) => [e.pid, e]));
  const out = new Map<string, ManagedEntry>();
  for (const s of services) {
    for (const pid of [s.launcher?.pid, s.pid]) {
      if (pid === undefined) continue;
      const e = byPid.get(pid);
      if (e && e.startedAt === snapshot.processes.get(pid)?.startedAt) {
        out.set(s.id, e);
        break;
      }
    }
  }
  return out;
}

export interface RowOptions {
  filter: string;
  grouped: boolean;
  showAll: boolean;
  forgottenOnly: boolean;
}

export type Row =
  | { kind: 'group'; key: string; group: Group; count: number; memoryBytes: number }
  | { kind: 'service'; key: string; service: Service; group: Group };

function haystack(s: Service, g: Group): string {
  return [
    s.name,
    s.command ?? '',
    s.ports.map((p) => `:${p.port} ${p.port}`).join(' '),
    g.name,
    g.project?.workspace ?? '',
    g.project?.branch ?? '',
    g.project?.root ?? '',
    s.cwd ?? '',
    s.container?.name ?? '',
    s.container?.image ?? '',
    s.user ?? '',
    s.category,
    s.forgotten ? 'forgotten' : '',
  ]
    .join(' ')
    .toLowerCase();
}

/** Every word of the filter must appear somewhere (name, port, project, branch, folder, image...). */
export function matchesFilter(s: Service, g: Group, filter: string): boolean {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const h = haystack(s, g);
  return words.every((w) => h.includes(w));
}

/** The rows to draw, in order: group headers and services (or a flat list sorted by port). */
export function buildRows(overview: Overview, opts: RowOptions): Row[] {
  const rows: Row[] = [];
  const visible = overview.groups.filter((g) => opts.showAll || !g.hiddenByDefault);
  const keep = (s: Service, g: Group) =>
    (!opts.forgottenOnly || !!s.forgotten) && matchesFilter(s, g, opts.filter);
  if (opts.grouped) {
    for (const g of visible) {
      const services = g.services.filter((s) => keep(s, g));
      if (services.length === 0) continue;
      rows.push({
        kind: 'group',
        key: `g:${g.id}`,
        group: g,
        count: services.length,
        // Only what is shown: a filter can hide some of a project's services.
        memoryBytes: services.reduce((n, s) => n + (s.memoryBytes ?? 0), 0),
      });
      for (const s of services) rows.push({ kind: 'service', key: s.id, service: s, group: g });
    }
    return rows;
  }
  const flat = visible.flatMap((g) => g.services.filter((s) => keep(s, g)).map((s) => ({ s, g })));
  flat.sort((a, b) => (a.s.ports[0]?.port ?? 0) - (b.s.ports[0]?.port ?? 0));
  for (const { s, g } of flat) rows.push({ kind: 'service', key: s.id, service: s, group: g });
  return rows;
}

/**
 * Moves the selection by `delta` service rows (group headers are skipped).
 * When `from` is not a service row (nothing selected yet), returns the first
 * service row at or after it.
 */
export function moveSelection(rows: Row[], from: number, delta: number): number {
  const selectable = rows.flatMap((r, i) => (r.kind === 'service' ? [i] : []));
  if (selectable.length === 0) return -1;
  const pos = selectable.indexOf(from);
  if (pos < 0) return selectable.find((i) => i >= from) ?? selectable[selectable.length - 1]!;
  return selectable[Math.max(0, Math.min(selectable.length - 1, pos + delta))]!;
}

/** Keeps the selected row inside the viewport; returns the new first visible row. */
export function scrollFor(selected: number, top: number, height: number, total: number): number {
  if (height <= 0) return 0;
  let t = top;
  if (selected >= 0) {
    if (selected < t) t = selected;
    if (selected >= t + height) t = selected - height + 1;
    // Keep one row (usually the group header) visible above the selection.
    if (height > 1 && selected === t && selected > 0) t = selected - 1;
  }
  return Math.max(0, Math.min(t, Math.max(0, total - height)));
}

export interface Totals {
  services: number;
  projects: number;
  forgotten: number;
  /** What stopping the forgotten services would free, their launchers included. */
  forgottenBytes: number;
  hidden: number;
}

export function totals(view: View, showAll: boolean): Totals {
  const { overview, snapshot } = view;
  const groups = overview.groups.filter((g) => showAll || !g.hiddenByDefault);
  const services = groups.flatMap((g) => g.services);
  const forgotten = services.filter((s) => s.forgotten);
  return {
    services: services.length,
    projects: groups.filter((g) => g.kind === 'project').length,
    forgotten: forgotten.length,
    forgottenBytes: wouldFree(forgotten, (s) => planStop(s, snapshot, overview.services)).total,
    hidden: overview.groups
      .filter((g) => g.hiddenByDefault && !showAll)
      .reduce((n, g) => n + g.services.length, 0),
  };
}

/** Probably-forgotten services, the ones using the most memory first. */
export function forgottenServices(view: View): Service[] {
  return view.overview.services
    .filter((s) => s.forgotten)
    .sort(
      (a, b) =>
        (b.memoryBytes ?? 0) - (a.memoryBytes ?? 0) || (a.ports[0]?.port ?? 0) - (b.ports[0]?.port ?? 0),
    );
}
