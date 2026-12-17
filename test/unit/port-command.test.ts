import { describe, expect, it } from 'vitest';
import { parsePortArg } from '../../src/commands/port.js';
import { listJson } from '../../src/commands/list.js';
import { describeService, servicesOnPort } from '../../src/render/port.js';
import { machine } from '../helpers/fakes.js';

const { view } = machine();
const o = view.overview;
const on = (port: number) => servicesOnPort(o, port)[0]!;
const text = (port: number) => describeService(on(port), port, o).join('\n');

describe('portwrangler <port>', () => {
  it('accepts 3000 and :3000, and nothing else', () => {
    expect(parsePortArg('3000')).toBe(3000);
    expect(parsePortArg(':8080')).toBe(8080);
    expect(parsePortArg(' 22 ')).toBe(22);
    for (const bad of ['0', '65536', 'abc', '30x', '', '-1', '3000.5']) expect(parsePortArg(bad)).toBeNull();
  });

  it('finds what listens on a port', () => {
    expect(on(3000).id).toBe('pid:4100');
    expect(servicesOnPort(o, 1)).toEqual([]);
  });

  it('describes a dev server in plain language', () => {
    const t = text(3000);
    expect(t).toContain(':3000 is used by next dev (pid 4100) in shop-frontend (main)');
    expect(t).toMatch(/folder\s+\/projects\/shop/);
    expect(t).toMatch(/started\s+2h ago by "npm run dev" \(pid 4000\)/);
    expect(t).toMatch(/memory\s+300 MB · 0.4% CPU/);
    expect(t).toMatch(/address\s+http:\/\/localhost:3000 · 2 open connections/);
    expect(t).not.toContain('forgotten');
  });

  it('flags forgotten, supervised and read-only services', () => {
    expect(text(8000)).toContain('Probably forgotten: running 9d, no open connections.');
    expect(text(6379)).toContain('Kept running by launchd (homebrew.mxcl.redis).');
    const ssh = text(22);
    expect(ssh).toContain('(pid 22), owned by root');
    expect(ssh).toContain('Read-only. Owned by root');
    expect(ssh).toMatch(/address\s+ssh:\/\/localhost:22/);
  });

  it('describes a container with its compose project and connection string', () => {
    const t = text(5432);
    expect(t).toContain(
      ':5432 is used by Docker container shop-db-1 (postgres:16), compose project shop (service db)',
    );
    expect(t).toMatch(/status\s+Up 3 hours/);
    expect(t).toMatch(/address\s+postgresql:\/\/localhost:5432/);
  });
});

describe('list --json', () => {
  it('has a stable top-level shape and hides system groups unless asked', () => {
    const doc = listJson(o, false) as { schemaVersion: number; groups: { name: string }[] };
    expect(Object.keys(doc)).toEqual([
      'schemaVersion',
      'generatedAt',
      'platform',
      'docker',
      'groups',
      'warnings',
    ]);
    expect(doc.schemaVersion).toBe(1);
    const all = listJson(o, true) as { groups: unknown[] };
    expect(all.groups.length).toBeGreaterThan(doc.groups.length);
    expect(JSON.parse(JSON.stringify(all))).toEqual(all);
  });
});
