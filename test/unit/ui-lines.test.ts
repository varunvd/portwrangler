import { describe, expect, it } from 'vitest';
import { detailLines, fitLine, groupLine, lineText, portsCell, serviceLine } from '../../src/ui/lines.js';
import { bind, machine, svc } from '../helpers/fakes.js';

const byId = (id: string) => machine().services.find((s) => s.id === id)!;

describe('fitLine', () => {
  it('pads short lines and cuts long ones to the exact width', () => {
    expect(lineText(fitLine([{ text: 'abc' }], 6))).toBe('abc   ');
    expect(lineText(fitLine([{ text: 'abcdef' }, { text: 'ghi' }], 5))).toBe('abcd…');
    expect(lineText(fitLine([{ text: 'abc' }, { text: 'defgh' }], 6))).toBe('abcde…');
  });
});

describe('portsCell', () => {
  it('lists ports and summarises the ones that do not fit', () => {
    expect(portsCell(svc({ id: 'a', name: 'a', ports: [bind(3000)] }))).toBe(':3000');
    expect(portsCell(svc({ id: 'a', name: 'a', ports: [bind(3000), bind(3001)] }))).toBe(':3000 :3001');
    const many = svc({ id: 'a', name: 'a', ports: [bind(3000), bind(3001), bind(3002), bind(3003)] });
    expect(portsCell(many)).toBe(':3000 +3');
  });
});

describe('serviceLine', () => {
  it('fills the width exactly, with ports, name, pid, memory and uptime', () => {
    for (const width of [60, 80, 120]) {
      const text = lineText(serviceLine(byId('pid:4100'), width, { selected: true, managed: false }));
      expect(text).toHaveLength(width);
      expect(text).toMatch(/^› :3000\s+next dev\s/);
      expect(text).toContain('300 MB');
      expect(text).toContain('2h');
      if (width >= 72) expect(text).toContain('pid 4100');
      else expect(text).not.toContain('pid 4100');
    }
  });

  it('flags forgotten, read-only, supervised and PortWrangler-started services', () => {
    const line = (id: string, managed = false) =>
      lineText(serviceLine(byId(id), 100, { selected: false, managed }));
    expect(line('pid:5000')).toContain('⚠ forgotten');
    expect(line('pid:22')).toContain('read-only');
    expect(line('pid:6000')).toContain('launchd');
    expect(line('pid:4200', true)).toContain('logs');
  });

  it('adds the project name in the flat list and never overflows', () => {
    const s = svc({ id: 'x', name: 'x'.repeat(200), ports: [bind(1)], pid: 1, uptimeSec: 9e6 });
    const text = lineText(serviceLine(s, 80, { selected: false, managed: false, groupLabel: 'shop' }));
    expect(text).toHaveLength(80);
    const t2 = lineText(
      serviceLine(byId('pid:4100'), 100, { selected: false, managed: false, groupLabel: 'shop-frontend' }),
    );
    expect(t2).toMatch(/next dev {2}shop-frontend/);
  });
});

describe('groupLine', () => {
  it('shows project, branch, folder, count and memory', () => {
    const { view } = machine();
    const shop = view.overview.groups.find((g) => g.name === 'shop-frontend')!;
    const text = lineText(groupLine(shop, 2, 100));
    expect(text).toHaveLength(100);
    expect(text).toMatch(/^shop-frontend \(main\) {2}\/projects\/shop/);
    expect(text).toMatch(/2 services {2}500 MB $/);
  });
});

describe('detailLines', () => {
  const text = (id: string) =>
    detailLines(byId(id), 120)
      .map(lineText)
      .map((l) => l.trimEnd());

  it('always gives three lines', () => {
    for (const s of machine().services) expect(detailLines(s, 80)).toHaveLength(3);
  });

  it('describes a process: pid, folder, URL, stats and who started it', () => {
    const [a, b, c] = text('pid:4100');
    expect(a).toBe('next dev  pid 4100 · dev  ·  /projects/shop');
    expect(b).toBe('http://localhost:3000  ·  300 MB · 0.4% CPU · up 2h · 2 open connections');
    expect(c).toBe('Started by "npm run dev" (pid 4000).');
  });

  it('explains forgotten, read-only and supervised services', () => {
    expect(text('pid:5000')[2]).toBe('⚠ Probably forgotten: running 9d, no open connections.');
    expect(text('pid:22')[2]).toMatch(/^Read-only\. Owned by root/);
    expect(text('pid:6000')[2]).toBe('Kept running by launchd (homebrew.mxcl.redis).');
  });

  it('describes a container with a connection string', () => {
    const [a, b] = text('container:abc123def456');
    expect(a).toBe('db (docker: postgres)  container shop-db-1 · postgres:16 · Up 3 hours');
    expect(b).toBe('postgresql://localhost:5432  ·  0 open connections  ·  compose project shop, service db');
  });
});
