import { render } from 'ink-testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { planStop, type StopPlan, type StopResult } from '../../src/actions/stop.js';
import type { Actions } from '../../src/ui/actions.js';
import { CleanApp } from '../../src/ui/Clean.js';
import { forgottenServices, type View } from '../../src/ui/rows.js';
import { machine, viewOf } from '../helpers/fakes.js';

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const DOWN = '\x1b[B';
const ENTER = '\r';
const ESC = '\x1b';

/** The fake machine with Storybook and the compose Postgres forgotten too. */
function messyView(): View {
  const { services, snap } = machine();
  for (const s of services) {
    if (s.id === 'pid:4200') s.forgotten = { reason: 'running 1h 56m, no open connections' };
    if (s.kind === 'container') s.forgotten = { reason: 'running 3h, no open connections' };
  }
  return viewOf(services, snap);
}

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

function start(
  stop: (plan: StopPlan, force: boolean) => Promise<StopResult>,
  opts: { autoForce?: boolean; view?: View } = {},
) {
  const view = opts.view ?? messyView();
  const actions = {
    planStop: vi.fn((s, v) => planStop(s, v.snapshot, v.overview.services)) as Actions['planStop'],
    stop: vi.fn(stop),
  };
  const r = render(
    <CleanApp actions={actions} view={view} size={{ columns: 100, rows: 24 }} autoForce={!!opts.autoForce} />,
  );
  unmount = r.unmount;
  const press = async (...keys: string[]) => {
    for (const k of keys) {
      r.stdin.write(k);
      await tick();
    }
    return r.lastFrame() ?? '';
  };
  /** The last frame with text: when the app exits, the test renderer records an empty frame after it. */
  const final = () => [...r.frames].reverse().find((f) => f.trim()) ?? '';
  return { r, view, actions, press, frame: () => r.lastFrame() ?? '', final };
}

describe('forgottenServices', () => {
  it('lists forgotten services, the biggest first', () => {
    expect(forgottenServices(messyView()).map((s) => s.id)).toEqual([
      'pid:4200',
      'pid:5000',
      'container:abc123def456',
    ]);
  });
});

describe('the clean screen', () => {
  it('preselects everything forgotten, with memory, uptime and the reason', async () => {
    const { frame } = start(async () => ({ status: 'stopped' }));
    await tick();
    const f = frame();
    expect(f).toContain('PortWrangler clean');
    expect(f).toContain('3 probably forgotten · 280 MB');
    expect(f).toMatch(/› \[x\] :6006\s+storybook dev -p 6006\s+shop-frontend \(main\)\s+200 MB\s+1h 56m/);
    expect(f).toMatch(/\[x\] :8000\s+uvicorn app:app --port 8000\s+orders-api \(feature\/x\)\s+80 MB\s+9d/);
    // Docker does not report a container's memory here: no figure, rather than "0 KB".
    expect(f).toMatch(/\[x\] :5432\s+db \(docker: postgres\)\s+\S.*\S\s+3h$/m);
    expect(f).not.toContain('0 KB');
    expect(f).toContain('⚠ Running 1h 56m, no open connections.');
    expect(f).toContain('3 selected · about 280 MB');
    expect(f).not.toContain('next dev'); // in use
    expect(f).not.toContain('redis'); // not forgotten
  });

  it('toggles with space and a, and asks before stopping only what is selected', async () => {
    const { press, actions } = start(async () => ({ status: 'stopped' }));
    await tick();
    let f = await press(' ');
    expect(f).toContain('› [ ] :6006');
    expect(f).toContain('2 selected · about 80 MB');
    f = await press('a');
    expect(f).toContain('3 selected');
    f = await press('a');
    expect(f).toContain('0 selected');
    // Enter with nothing selected does nothing.
    f = await press(ENTER);
    expect(f).toContain('0 selected');
    f = await press(DOWN, ' ');
    expect(f).toContain('› [x] :8000');
    f = await press(ENTER);
    // The same figure as in the list: what the stop ends.
    expect(f).toContain('Stop 1 service and free about 80 MB?');
    expect(f).toContain('• Stop uvicorn app:app --port 8000 on :8000 (pid 5000)');
    expect(f).not.toContain('storybook');
    expect(f).toContain('y stop   n go back');
    expect(actions.stop).not.toHaveBeenCalled();
    // n goes back to the list with the selection kept.
    f = await press('n');
    expect(f).toContain('1 selected');
    expect(actions.stop).not.toHaveBeenCalled();
  });

  it('counts the launcher that stops too, in the list as in the confirmation', async () => {
    // next dev (300 MB) was started by "npm run dev" (50 MB), which stops with it.
    const { services, snap } = machine();
    for (const s of services)
      if (s.id === 'pid:4100') s.forgotten = { reason: 'running 2h, no open connections' };
    const { press, frame } = start(async () => ({ status: 'stopped' }), { view: viewOf(services, snap) });
    await tick();
    const f = frame();
    expect(f).toContain('2 probably forgotten · 430 MB');
    expect(f).toMatch(/\[x\] :3000\s+next dev\s+shop-frontend \(main\)\s+350 MB/);
    expect(f).toContain('2 selected · about 430 MB');
    const confirm = await press(ENTER);
    expect(confirm).toContain('Stop 2 services and free about 430 MB?');
    expect(confirm).toContain('2 processes, about 350 MB of memory.');
  });

  it('stops the selection after y and reports what was freed', async () => {
    const { press, actions, final } = start(async () => ({ status: 'stopped' }));
    await tick();
    // The figure the list showed (280 MB), all the way to the result.
    expect(await press(ENTER)).toContain('Stop 3 services and free about 280 MB?');
    await press('y');
    await tick(80);
    expect(actions.stop).toHaveBeenCalledTimes(3);
    expect(vi.mocked(actions.stop).mock.calls.map(([p, force]) => [p.service.id, force])).toEqual([
      ['pid:4200', false],
      ['pid:5000', false],
      ['container:abc123def456', false],
    ]);
    const last = final();
    // The header stays, so the screen does not jump when the stops are done.
    expect(last).toContain('PortWrangler clean  3 probably forgotten · 280 MB');
    expect(last).toContain('✓ storybook dev -p 6006');
    expect(last).toContain('✓ db (docker: postgres)');
    expect(last).toContain('Stopped 3 of 3, about 280 MB freed.');
  });

  it('asks before force-stopping what ignores SIGTERM', async () => {
    const stop = async (plan: StopPlan, force: boolean): Promise<StopResult> =>
      plan.service.id === 'pid:5000' && !force
        ? { status: 'still-running', remaining: plan.targets }
        : { status: 'stopped' };
    const { press, actions, final } = start(stop);
    await tick();
    await press(ENTER, 'y');
    await tick(80);
    let f = final();
    expect(f).toContain('uvicorn app:app --port 8000 did not stop within 5 seconds.');
    expect(f).toContain('y force stop   n leave running');
    await press('y');
    await tick(80);
    f = final();
    expect(
      vi
        .mocked(actions.stop)
        .mock.calls.filter(([, force]) => force)
        .map(([p]) => p.service.id),
    ).toEqual(['pid:5000']);
    expect(f).toContain('Stopped 3 of 3');
  });

  it('can leave stubborn processes running', async () => {
    const stop = async (plan: StopPlan): Promise<StopResult> =>
      plan.service.id === 'pid:5000'
        ? { status: 'still-running', remaining: plan.targets }
        : { status: 'stopped' };
    const { press, final } = start(stop);
    await tick();
    await press(ENTER, 'y');
    await tick(80);
    await press('n');
    await tick(40);
    const f = final();
    expect(f).toContain('✗ uvicorn app:app --port 8000 is still running');
    expect(f).toContain('Stopped 2 of 3');
  });

  it('with --force, force-stops without asking', async () => {
    const stop = async (plan: StopPlan, force: boolean): Promise<StopResult> =>
      plan.service.id === 'pid:5000' && !force
        ? { status: 'still-running', remaining: plan.targets }
        : { status: 'stopped' };
    const { press, final } = start(stop, { autoForce: true });
    await tick();
    await press(ENTER, 'y');
    await tick(120);
    expect(final()).toContain('Stopped 3 of 3');
  });

  it('quits with q or Escape without stopping anything', async () => {
    const { press, actions, final } = start(async () => ({ status: 'stopped' }));
    await tick();
    await press(ESC);
    expect(final()).toContain('Nothing was stopped.');
    expect(actions.stop).not.toHaveBeenCalled();
  });
});
