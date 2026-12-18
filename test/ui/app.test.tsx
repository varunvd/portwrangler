import { render } from 'ink-testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RestartPlan } from '../../src/actions/restart.js';
import { planStop, type StopResult } from '../../src/actions/stop.js';
import type { Actions } from '../../src/ui/actions.js';
import { App } from '../../src/ui/App.js';
import type { View } from '../../src/ui/rows.js';
import { machine } from '../helpers/fakes.js';

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const ESC = '\x1b';
const DOWN = '\x1b[B';
const UP = '\x1b[A';
const ENTER = '\r';

function fakeActions(view: View, over: Partial<Actions> = {}) {
  const actions = {
    load: vi.fn(async () => view),
    planStop: vi.fn((s, v) => planStop(s, v.snapshot, v.overview.services)),
    stop: vi.fn(async (): Promise<StopResult> => ({ status: 'stopped' })),
    planRestart: vi.fn(async (s) => {
      const plan: RestartPlan = {
        kind: 'process',
        service: s,
        argv: ['npm', 'run', 'dev'],
        cwd: '/projects/shop',
        commandText: 'npm run dev',
        logName: 'shop-frontend-3000',
        source: 'captured',
        title: `Restart ${s.name}`,
        details: ['Stops pid 4000 ("npm run dev"), then runs:', '  $ npm run dev', '  in ~/code/shop'],
      };
      return { ok: true as const, plan };
    }),
    restart: vi.fn(async () => ({ status: 'started' as const, pid: 7777, logFile: '/tmp/shop.log' })),
    open: vi.fn(async () => {}),
    copy: vi.fn(async () => 'pbcopy'),
    logSource: vi.fn((s) =>
      s.kind === 'container' ? { kind: 'docker' as const, id: s.container.id, name: s.container.name } : null,
    ),
    follow: vi.fn((_src, onChunk) => {
      onChunk('\x1b[32mready\x1b[39m on 5432\nconnection received\npartial');
      return { stop: vi.fn() };
    }),
    ...over,
  } satisfies Actions;
  return actions;
}

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

async function start(over: Partial<Actions> = {}, rows = 30) {
  const { view } = machine();
  const actions = fakeActions(view, over);
  const r = render(<App actions={actions} initial={view} refreshMs={0} size={{ columns: 101, rows }} />);
  unmount = r.unmount;
  await tick();
  const press = async (...keys: string[]) => {
    for (const k of keys) {
      r.stdin.write(k);
      await tick();
    }
    return r.lastFrame() ?? '';
  };
  /** Moves the selection to the row whose text contains `text`. */
  const selectRow = async (text: string) => {
    await press('\x1b[H'); // Home
    for (let i = 0; i < 10; i++) {
      const line = (r.lastFrame() ?? '').split('\n').find((l) => l.startsWith('›'));
      if (line?.includes(text)) return;
      await press(DOWN);
    }
    throw new Error(`row "${text}" not found`);
  };
  return { r, actions, press, selectRow, frame: () => r.lastFrame() ?? '' };
}

describe('the interactive screen', () => {
  it('shows services grouped by project, with totals and details of the selection', async () => {
    const { frame } = await start();
    const f = frame();
    expect(f).toContain('PortWrangler');
    expect(f).toContain('5 services · 2 projects · ⚠ 1 probably forgotten (80 MB)');
    expect(f).toMatch(/orders-api \(feature\/x\)/);
    expect(f).toMatch(/shop-frontend \(main\)/);
    expect(f).toMatch(/› :8000 +uvicorn app:app --port 8000/);
    expect(f).toContain('⚠ Probably forgotten: running 9d, no open connections.');
    expect(f).not.toContain('sshd');
  });

  it('moves with the arrow keys, skipping group headers', async () => {
    const { press } = await start();
    expect(await press(DOWN)).toMatch(/› :3000 +next dev/);
    expect(await press(DOWN)).toMatch(/› :6006 +storybook/);
    expect(await press(UP, UP, UP)).toMatch(/› :8000 +uvicorn/);
  });

  it('asks before stopping, and stops nothing on "n"', async () => {
    const { press, selectRow, actions } = await start();
    await selectRow('next dev');
    const f = await press('k');
    expect(f).toContain('Stop next dev on :3000 (pid 4100)?');
    expect(f).toContain('It was started by "npm run dev" (pid 4000), which stops too.');
    expect(f).toContain('y stop   n cancel');
    expect(await press('n')).toContain('Nothing was stopped.');
    expect(actions.stop).not.toHaveBeenCalled();
  });

  it('ignores other keys while asking', async () => {
    const { press, selectRow, actions } = await start();
    await selectRow('next dev');
    await press('k');
    const f = await press('x', ENTER, 'k', ' ');
    expect(f).toContain('Stop next dev on :3000 (pid 4100)?');
    expect(actions.stop).not.toHaveBeenCalled();
  });

  it('stops on "y" and refreshes the list', async () => {
    const { press, selectRow, actions } = await start();
    await selectRow('next dev');
    await press('k');
    const f = await press('y');
    expect(actions.stop).toHaveBeenCalledTimes(1);
    const [plan, force] = vi.mocked(actions.stop).mock.calls[0]!;
    expect(force).toBe(false);
    expect(plan.rootPid).toBe(4000);
    expect(f).toContain('Stopped next dev, about 350 MB freed.');
    expect(actions.load).toHaveBeenCalled();
  });

  it('asks again before force-stopping a process that ignored SIGTERM', async () => {
    const stop = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'still-running',
        remaining: [{ pid: 4100, startedAt: 'x', uid: 1, command: 'x' }],
      })
      .mockResolvedValueOnce({ status: 'stopped' });
    const { press, selectRow } = await start({ stop });
    await selectRow('next dev');
    await press('k');
    const f = await press('y');
    expect(f).toContain('next dev did not stop within 5 seconds');
    expect(f).toContain('y force stop   n leave it running');
    expect(stop).toHaveBeenCalledTimes(1);
    await press('y');
    expect(stop).toHaveBeenCalledTimes(2);
    expect(stop.mock.calls[1]![1]).toBe(true);
  });

  it('leaves a stubborn process running on "n"', async () => {
    const stop = vi.fn().mockResolvedValue({ status: 'still-running', remaining: [] });
    const { press, selectRow } = await start({ stop });
    await selectRow('next dev');
    await press('k', 'y');
    expect(await press('n')).toContain('next dev was left running.');
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('explains why a supervised service is not stopped', async () => {
    const { press, selectRow, actions } = await start();
    await selectRow('redis-server');
    const f = await press('k');
    expect(f).toContain('PortWrangler will not stop redis-server 127.0.0.1:6379');
    expect(f).toContain('brew services stop redis');
    await press('y');
    expect(actions.stop).not.toHaveBeenCalled();
  });

  it('shows the command and folder before restarting', async () => {
    const { press, selectRow, actions } = await start();
    await selectRow('next dev');
    const f = await press('r');
    expect(f).toContain('Restart next dev?');
    expect(f).toContain('$ npm run dev');
    expect(f).toContain('in ~/code/shop');
    expect(f).toContain('y restart   n cancel');
    expect(actions.restart).not.toHaveBeenCalled();
    const after = await press('y');
    expect(actions.restart).toHaveBeenCalledTimes(1);
    expect(after).toContain('Started "npm run dev" again (pid 7777)');
  });

  it('cancels a restart on Escape', async () => {
    const { press, selectRow, actions } = await start();
    await selectRow('next dev');
    await press('r');
    expect(await press(ESC)).toContain('Nothing was restarted.');
    expect(actions.restart).not.toHaveBeenCalled();
  });

  it('opens and copies localhost URLs', async () => {
    const { press, selectRow, actions } = await start();
    await selectRow('next dev');
    expect(await press('o')).toContain('Opened http://localhost:3000');
    expect(actions.open).toHaveBeenCalledWith('http://localhost:3000');
    expect(await press('c')).toContain('Copied http://localhost:3000');
    expect(actions.copy).toHaveBeenCalledWith('http://localhost:3000');
  });

  it('does not open a database in the browser, but copies its connection string', async () => {
    const { press, selectRow, actions } = await start();
    await selectRow('db (docker: postgres)');
    expect(await press('o')).toContain('is not a web server. Press c to copy postgresql://localhost:5432');
    expect(actions.open).not.toHaveBeenCalled();
    await press('c');
    expect(actions.copy).toHaveBeenCalledWith('postgresql://localhost:5432');
  });

  it('follows container logs and goes back on Escape', async () => {
    const { press, selectRow, actions } = await start();
    await selectRow('db (docker: postgres)');
    const f = await press('l');
    expect(f).toContain('Logs: db (docker: postgres)');
    expect(f).toContain('connection received');
    expect(f).toContain('partial');
    expect(actions.follow).toHaveBeenCalledTimes(1);
    expect(await press(ESC)).toContain('shop-frontend (main)');
  });

  it('explains when logs are not available', async () => {
    const { press } = await start();
    const f = await press('l');
    expect(f).toContain('No logs for uvicorn');
    expect(f).toContain('Restart it with r and its output is captured from then on.');
    expect(await press('x')).toContain('shop-frontend (main)');
  });

  it('filters as you type and clears the filter on Escape', async () => {
    const { press } = await start();
    await press('/');
    const f = await press('s', 't', 'o', 'r', 'y');
    expect(f).toMatch(/› :6006 +storybook/);
    expect(f).not.toContain('uvicorn');
    expect(f).toContain('/ story▌');
    const kept = await press(ENTER);
    expect(kept).toContain('filter: story');
    expect(kept).toContain('k kill');
    const cleared = await press(ESC);
    expect(cleared).toContain('uvicorn');
    expect(cleared).not.toContain('filter:');
  });

  it('says when nothing matches the filter', async () => {
    const { press } = await start();
    await press('/', 'z', 'z', 'z', ENTER);
    expect(await press()).toContain('Nothing matches "zzz". Esc clears the filter.');
  });

  it('toggles grouping, forgotten-only and showing everything', async () => {
    const { press } = await start();
    const flat = await press('g');
    expect(flat).toContain('by port');
    expect(flat).not.toContain('shop-frontend (main)');
    expect(flat).toMatch(/:3000 +next dev {2}shop-frontend/);
    await press('g');
    const forgotten = await press('f');
    expect(forgotten).toContain('forgotten only');
    expect(forgotten).not.toContain('next dev');
    await press('f');
    const all = await press('a');
    expect(all).toContain('System and other users (read-only)');
    expect(all).toContain('sshd');
  });

  it('marks read-only processes and refuses to stop them', async () => {
    const { press, selectRow, actions } = await start();
    await press('a');
    await selectRow('sshd');
    const f = await press();
    expect(f).toContain('Read-only. Owned by root');
    expect(f).toContain('read-only   o open  c copy');
    expect(await press('k')).toContain('PortWrangler will not stop sshd');
    expect(actions.stop).not.toHaveBeenCalled();
  });

  it('shows help and returns on any key', async () => {
    const { press } = await start();
    const help = await press('?');
    expect(help).toContain('PortWrangler keys');
    expect(help).toContain('kill: stop the process and what started it (asks first)');
    expect(await press('x')).toContain('shop-frontend (main)');
  });

  it('keeps every frame within the screen size', async () => {
    const { press, selectRow, frame } = await start({}, 24);
    const check = () => {
      const lines = frame().split('\n');
      expect(lines.length).toBeLessThanOrEqual(24);
      for (const l of lines) expect(l.length).toBeLessThanOrEqual(100);
    };
    check();
    await selectRow('next dev');
    await press('r');
    check();
    await press(ESC, 'k');
    check();
  });
});

describe('the update notice', () => {
  it('shows a newer version only when the (opt-in) check finds one', async () => {
    const { view } = machine();
    const actions = fakeActions(view);
    const found = render(
      <App
        actions={actions}
        initial={view}
        refreshMs={0}
        size={{ columns: 101, rows: 24 }}
        checkUpdate={async () => '0.2.0'}
      />,
    );
    await tick();
    expect(found.lastFrame()!.split('\n')[0]).toMatch(/0\.2\.0 available\s+\? help/);
    found.unmount();

    const none = render(
      <App
        actions={actions}
        initial={view}
        refreshMs={0}
        size={{ columns: 101, rows: 24 }}
        checkUpdate={async () => null}
      />,
    );
    await tick();
    expect(none.lastFrame()).not.toContain('available');
    none.unmount();
  });
});
