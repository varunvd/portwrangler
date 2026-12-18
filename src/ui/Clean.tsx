import { Box, Text, render, useApp, useInput, useWindowSize, type RenderOptions } from 'ink';
import { useEffect, useMemo, useState } from 'react';
import { executeStops, freedBytes, wouldFree, type StopPlan, type StopResult } from '../actions/stop.js';
import { humanBytes, humanDuration, sentence, truncate } from '../format.js';
import { groupTitle } from '../render/text.js';
import type { Service } from '../services.js';
import type { Actions } from './actions.js';
import { portsCell } from './lines.js';
import { forgottenServices, scrollFor, type View } from './rows.js';

export interface CleanSummary {
  /** Services the user chose to stop. */
  chosen: number;
  stopped: number;
  freedBytes: number;
  /** Chosen but still running, refused or failed. */
  failed: number;
}

export interface Outcome {
  plan: StopPlan;
  result: StopResult;
}

type Phase =
  | { kind: 'pick' }
  | { kind: 'confirm'; plans: StopPlan[]; refused: string[] }
  | { kind: 'working'; message: string }
  | { kind: 'force'; stuck: StopPlan[] }
  | { kind: 'finished' };

export interface CleanProps {
  actions: Pick<Actions, 'planStop' | 'stop'>;
  view: View;
  /** Force-stop what ignores SIGTERM without asking (--force). */
  autoForce?: boolean;
  /** Fixed size, for tests. */
  size?: { columns: number; rows: number };
}

export function summarize(outcomes: Outcome[], refused: number): CleanSummary {
  const stopped = outcomes.filter((o) => o.result.status === 'stopped').length;
  return {
    chosen: outcomes.length + refused,
    stopped,
    freedBytes: freedBytes(outcomes),
    failed: outcomes.length - stopped + refused,
  };
}

function resultText(o: Outcome): string {
  switch (o.result.status) {
    case 'stopped':
      return `✓ ${o.plan.service.name}`;
    case 'still-running':
      return `✗ ${o.plan.service.name} is still running`;
    default:
      return `✗ ${o.plan.service.name} was not stopped: ${o.result.reason}`;
  }
}

/** `portwrangler clean`: pick forgotten services (all preselected) and stop them after one confirmation. */
export function CleanApp({ actions, view, autoForce, size }: CleanProps) {
  const { exit } = useApp();
  const win = useWindowSize();
  const width = Math.max(40, (size?.columns ?? win.columns) - 1);
  const rows = Math.max(10, size?.rows ?? win.rows);
  const items = useMemo(() => forgottenServices(view), [view]);
  // What stopping each one frees, its launcher (such as `npm run dev`) included: the same
  // figures as the confirmation and the result.
  const planned = useMemo(() => {
    const byId = new Map(items.map((s) => [s.id, actions.planStop(s, view)] as const));
    return (s: Service) => byId.get(s.id) ?? actions.planStop(s, view);
  }, [items, view, actions]);
  const frees = useMemo(() => wouldFree(items, planned), [items, planned]);
  const [cursor, setCursor] = useState(0);
  const [top, setTop] = useState(0);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(items.map((s) => s.id)));
  const [phase, setPhase] = useState<Phase>({ kind: 'pick' });
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [refusedCount, setRefusedCount] = useState(0);

  const selected = items.filter((s) => picked.has(s.id));
  const selectedBytes = wouldFree(selected, planned).total;
  const listHeight = Math.max(3, Math.min(items.length, rows - 6));

  useEffect(() => {
    if (phase.kind === 'finished') exit(summarize(outcomes, refusedCount));
    // Only the switch to "finished" matters; outcomes are final by then.
  }, [phase.kind]);

  const move = (to: number) => {
    const next = Math.max(0, Math.min(items.length - 1, to));
    setCursor(next);
    setTop((t) => scrollFor(next, t, listHeight, items.length));
  };

  const stopAll = async (plans: StopPlan[], force: boolean): Promise<void> => {
    const verb = force ? 'Force-stopping' : 'Stopping';
    setPhase({
      kind: 'working',
      message: `${verb} ${plans.length} service${plans.length === 1 ? '' : 's'}…`,
    });
    const done = await executeStops(
      plans,
      (plan) => actions.stop(plan, force),
      (plan, result) => setOutcomes((prev) => [...prev.filter((o) => o.plan !== plan), { plan, result }]),
    );
    const stuck = done.filter((o) => o.result.status === 'still-running').map((o) => o.plan);
    if (stuck.length && !force && autoForce) return stopAll(stuck, true);
    setPhase(stuck.length && !force ? { kind: 'force', stuck } : { kind: 'finished' });
  };

  useInput((input, key) => {
    if (phase.kind === 'pick') {
      if (key.upArrow) move(cursor - 1);
      else if (key.downArrow) move(cursor + 1);
      else if (key.pageUp) move(cursor - listHeight);
      else if (key.pageDown) move(cursor + listHeight);
      else if (input === ' ' || input === 'x') {
        const id = items[cursor]?.id;
        if (!id) return;
        setPicked((p) => {
          const next = new Set(p);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      } else if (input === 'a') {
        setPicked((p) => (p.size === items.length ? new Set() : new Set(items.map((s) => s.id))));
      } else if (key.return && selected.length) {
        const plans: StopPlan[] = [];
        const refused: string[] = [];
        for (const s of selected) {
          const res = actions.planStop(s, view);
          if (res.ok) plans.push(res.plan);
          else refused.push(`${s.name}: ${res.reason}`);
        }
        setRefusedCount(refused.length);
        setPhase({ kind: 'confirm', plans, refused });
      } else if (input === 'q' || key.escape) {
        setPhase({ kind: 'finished' });
      }
    } else if (phase.kind === 'confirm') {
      if ((input === 'y' || input === 'Y') && phase.plans.length) void stopAll(phase.plans, false);
      else if (input === 'n' || input === 'N' || input === 'q' || key.escape) {
        setRefusedCount(0);
        setPhase({ kind: 'pick' });
      }
    } else if (phase.kind === 'force') {
      if (input === 'y' || input === 'Y') void stopAll(phase.stuck, true);
      else if (input === 'n' || input === 'N' || input === 'q' || key.escape) setPhase({ kind: 'finished' });
    }
  });

  const total = frees.total;
  const header = (
    <Text wrap="truncate-end">
      <Text bold color="cyan">
        PortWrangler clean
      </Text>
      <Text color="gray">
        {'  '}
        {items.length} probably forgotten{total ? ` · ${humanBytes(total)}` : ''}
      </Text>
    </Text>
  );

  if (phase.kind === 'finished') {
    const s = summarize(outcomes, refusedCount);
    return (
      <Box flexDirection="column" width={width}>
        {header}
        {outcomes.map((o, i) => (
          <Text key={i} wrap="truncate-end" color={o.result.status === 'stopped' ? 'green' : 'red'}>
            {resultText(o)}
          </Text>
        ))}
        <Text bold>
          {outcomes.length === 0
            ? 'Nothing was stopped.'
            : `Stopped ${s.stopped} of ${outcomes.length}${s.freedBytes ? `, about ${humanBytes(s.freedBytes)} freed` : ''}.`}
        </Text>
      </Box>
    );
  }

  if (phase.kind !== 'pick') {
    const lines: { text: string; color?: string; bold?: boolean }[] = [];
    if (phase.kind === 'confirm') {
      const bytes = freedBytes(phase.plans.map((plan) => ({ plan, result: { status: 'stopped' } })));
      const n = phase.plans.length;
      lines.push({
        text: n
          ? `Stop ${n} service${n === 1 ? '' : 's'}${bytes ? ` and free about ${humanBytes(bytes)}` : ''}?`
          : 'PortWrangler will not stop any of these.',
        bold: true,
      });
      for (const p of phase.plans) {
        lines.push({ text: `  • ${p.title}` });
        for (const d of p.details) lines.push({ text: `      ${d}`, color: 'gray' });
      }
      for (const r of phase.refused) lines.push({ text: `  Skipped ${r}`, color: 'yellow' });
      lines.push({ text: n ? 'y stop   n go back' : 'n go back', color: 'cyan' });
    } else {
      for (const o of outcomes) {
        lines.push({ text: resultText(o), color: o.result.status === 'stopped' ? 'green' : 'red' });
      }
      if (phase.kind === 'force') {
        lines.push({
          text: `${phase.stuck.map((p) => p.service.name).join(', ')} did not stop within 5 seconds.`,
          color: 'yellow',
        });
        lines.push({
          text: 'Force-stop with SIGKILL (no clean-up)?   y force stop   n leave running',
          color: 'cyan',
        });
      } else {
        lines.push({ text: phase.message, color: 'yellow' });
      }
    }
    // Keep the question at the bottom when there are more lines than rows.
    const shown =
      lines.length > rows - 2
        ? [...lines.slice(0, rows - 4), { text: '  …' }, lines[lines.length - 1]!]
        : lines;
    return (
      <Box flexDirection="column" width={width}>
        {header}
        {shown.map((l, i) => (
          <Text key={i} wrap="truncate-end" color={l.color} bold={l.bold}>
            {l.text || ' '}
          </Text>
        ))}
      </Box>
    );
  }

  const visible = items.slice(top, top + listHeight);
  const current = items[cursor];
  const groupOf = (s: Service) => view.overview.groups.find((g) => g.services.includes(s));
  return (
    <Box flexDirection="column" width={width}>
      {header}
      {visible.map((s, i) => {
        const index = top + i;
        const g = groupOf(s);
        const where = g ? (g.project ? groupTitle(g) : g.name) : '';
        const ports = portsCell(s).padEnd(11);
        const mem = humanBytes(frees.each.get(s.id)).padStart(9);
        const up = (s.uptimeSec !== undefined ? humanDuration(s.uptimeSec) : '').padStart(9);
        // marker 2 + box 4 + ports 11 + space 1 + memory 9 + uptime 9
        const room = Math.max(12, width - 36);
        const nameWidth = Math.max(8, Math.min(28, Math.floor(room * 0.5)));
        const whereWidth = Math.max(0, room - nameWidth - 1);
        const on = picked.has(s.id);
        return (
          <Text key={s.id} wrap="truncate-end" inverse={index === cursor}>
            <Text color="cyan">{index === cursor ? '› ' : '  '}</Text>
            <Text color={on ? 'green' : 'gray'}>{on ? '[x] ' : '[ ] '}</Text>
            <Text color="cyan">{ports} </Text>
            <Text>{truncate(s.name, nameWidth).padEnd(nameWidth)} </Text>
            <Text color="gray">{truncate(where, whereWidth).padEnd(whereWidth)}</Text>
            <Text color="yellow">{mem}</Text>
            <Text color="gray">{up}</Text>
          </Text>
        );
      })}
      <Text wrap="truncate-end" color="yellow">
        {/* The highlighted row names the service, so the reason gets the whole line. */}
        {current?.forgotten ? `  ⚠ ${sentence(current.forgotten.reason)}` : ' '}
      </Text>
      <Text wrap="truncate-end">
        <Text bold>
          {selected.length} selected{selectedBytes ? ` · about ${humanBytes(selectedBytes)}` : ''}
        </Text>
        <Text color="cyan">{'   space select  a all/none  Enter stop selected  q quit'}</Text>
      </Text>
    </Box>
  );
}

/** Opens the clean-up screen. Like mountApp, only called in a terminal, so it always draws. */
export function mountClean(props: CleanProps, options: RenderOptions = {}) {
  return render(<CleanApp {...props} />, { exitOnCtrlC: true, interactive: true, ...options });
}
