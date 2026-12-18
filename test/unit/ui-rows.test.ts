import { describe, expect, it } from 'vitest';
import type { ManagedEntry } from '../../src/state.js';
import {
  buildRows,
  managedIndex,
  matchesFilter,
  moveSelection,
  scrollFor,
  totals,
  type RowOptions,
} from '../../src/ui/rows.js';
import { machine, proc, snapshot, svc } from '../helpers/fakes.js';

const base: RowOptions = { filter: '', grouped: true, showAll: false, forgottenOnly: false };
const keys = (opts: Partial<RowOptions>) =>
  buildRows(machine().view.overview, { ...base, ...opts }).map((r) => r.key);

describe('buildRows', () => {
  it('groups by project, then compose, then background services, hiding the system', () => {
    expect(keys({})).toEqual([
      'g:project:/projects/api',
      'pid:5000',
      'g:project:/projects/shop',
      'pid:4100',
      'pid:4200',
      'g:compose:shop',
      'container:abc123def456',
      'g:services',
      'pid:6000',
    ]);
  });

  it('shows desktop apps and system processes with showAll', () => {
    expect(keys({ showAll: true }).slice(-2)).toEqual(['g:system', 'pid:22']);
  });

  it('lists services by port when ungrouped', () => {
    expect(keys({ grouped: false })).toEqual([
      'pid:4100',
      'container:abc123def456',
      'pid:4200',
      'pid:6000',
      'pid:5000',
    ]);
  });

  it('filters on every word: name, port, project, branch', () => {
    expect(keys({ filter: 'shop' })).toEqual([
      'g:project:/projects/shop',
      'pid:4100',
      'pid:4200',
      'g:compose:shop',
      'container:abc123def456',
    ]);
    expect(keys({ filter: ':6006' })).toEqual(['g:project:/projects/shop', 'pid:4200']);
    expect(keys({ filter: 'feature/x' })).toEqual(['g:project:/projects/api', 'pid:5000']);
    expect(keys({ filter: 'shop next' })).toEqual(['g:project:/projects/shop', 'pid:4100']);
    expect(keys({ filter: 'POSTGRES' })).toEqual(['g:compose:shop', 'container:abc123def456']);
    expect(keys({ filter: 'nothing-like-this' })).toEqual([]);
  });

  it('shows only forgotten services when asked', () => {
    expect(keys({ forgottenOnly: true })).toEqual(['g:project:/projects/api', 'pid:5000']);
  });

  it('matchesFilter ignores extra spaces', () => {
    const { services, view } = machine();
    const g = view.overview.groups.find((x) => x.services.includes(services[0]!))!;
    expect(matchesFilter(services[0]!, g, '   ')).toBe(true);
    expect(matchesFilter(services[0]!, g, '  next   3000 ')).toBe(true);
  });
});

describe('moveSelection', () => {
  const rows = buildRows(machine().view.overview, base);
  it('skips group headers and stops at both ends', () => {
    expect(moveSelection(rows, 1, 1)).toBe(3);
    expect(moveSelection(rows, 3, -1)).toBe(1);
    expect(moveSelection(rows, 1, -1)).toBe(1);
    expect(moveSelection(rows, 8, 1)).toBe(8);
    expect(moveSelection(rows, 1, 100)).toBe(8);
  });
  it('picks the next service row when starting on a header or past the end', () => {
    expect(moveSelection(rows, 0, 0)).toBe(1);
    expect(moveSelection(rows, 5, 0)).toBe(6);
    expect(moveSelection(rows, 99, 0)).toBe(8);
    expect(moveSelection([], 0, 1)).toBe(-1);
  });
});

describe('scrollFor', () => {
  it('keeps the selection on screen with one row of context above it', () => {
    expect(scrollFor(0, 0, 5, 20)).toBe(0);
    expect(scrollFor(4, 0, 5, 20)).toBe(0);
    expect(scrollFor(5, 0, 5, 20)).toBe(1);
    expect(scrollFor(10, 0, 5, 20)).toBe(6);
    expect(scrollFor(6, 6, 5, 20)).toBe(5);
    expect(scrollFor(19, 0, 5, 20)).toBe(15);
    expect(scrollFor(3, 10, 5, 4)).toBe(0);
    expect(scrollFor(3, 3, 1, 20)).toBe(3);
  });
});

describe('group rows', () => {
  it('count and add up only the services shown', () => {
    const { view } = machine();
    const group = (opts: Partial<RowOptions>) =>
      buildRows(view.overview, { ...base, ...opts }).find(
        (r) => r.kind === 'group' && r.group.name === 'shop-frontend',
      );
    expect(group({})).toMatchObject({ count: 2, memoryBytes: 500 * 1024 * 1024 });
    expect(group({ filter: 'storybook' })).toMatchObject({ count: 1, memoryBytes: 200 * 1024 * 1024 });
  });
});

describe('totals', () => {
  it('counts visible services, projects and forgotten memory', () => {
    const { view } = machine();
    expect(totals(view, false)).toEqual({
      services: 5,
      projects: 2,
      forgotten: 1,
      forgottenBytes: 80 * 1024 * 1024,
      hidden: 1,
    });
    expect(totals(view, true).hidden).toBe(0);
  });
});

describe('managedIndex', () => {
  it('matches services to processes PortWrangler started, by pid and start time', () => {
    const snap = snapshot([proc(10, 1, 'npm run dev'), proc(11, 10, 'node vite'), proc(20, 1, 'node x')]);
    const a = svc({
      id: 'pid:11',
      name: 'vite',
      pid: 11,
      launcher: {
        pid: 10,
        command: 'npm run dev',
        pretty: 'npm run dev',
        startedAt: 'start-10',
        sharedWith: [],
      },
    });
    const b = svc({ id: 'pid:20', name: 'x', pid: 20 });
    const entry = (pid: number, startedAt: string): ManagedEntry => ({
      pid,
      startedAt,
      argv: ['npm', 'run', 'dev'],
      cwd: '/p',
      logFile: '/l',
      name: 'p',
      createdAt: 0,
    });
    const idx = managedIndex([a, b], snap, [entry(10, 'start-10'), entry(20, 'an older process')]);
    expect([...idx.keys()]).toEqual(['pid:11']);
  });
});
