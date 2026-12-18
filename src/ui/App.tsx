import { Box, Text, render, useApp, useInput, useWindowSize, type RenderOptions } from 'ink';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cleanLogLine, type LogSource } from '../actions/logs.js';
import type { RestartPlan, RestartResult } from '../actions/restart.js';
import type { StopPlan, StopResult } from '../actions/stop.js';
import { primaryEndpoint } from '../actions/url.js';
import { humanBytes, tildify } from '../format.js';
import type { Service } from '../services.js';
import type { Actions } from './actions.js';
import { detailLines, fitLine, groupLine, serviceLine, type Line, type Seg } from './lines.js';
import { buildRows, moveSelection, scrollFor, totals, type RowOptions, type View } from './rows.js';

type Tone = 'info' | 'ok' | 'warn' | 'error';

interface Status {
  text: string;
  tone: Tone;
}

type Mode =
  | { kind: 'list' }
  | { kind: 'filter' }
  | { kind: 'help' }
  | { kind: 'busy'; text: string }
  | { kind: 'notice'; title: string; lines: string[]; tone: Tone }
  | { kind: 'confirm-stop'; plan: StopPlan }
  | { kind: 'confirm-restart'; plan: RestartPlan }
  | { kind: 'force'; stop: StopPlan; restart?: RestartPlan; remaining: number }
  | { kind: 'logs'; source: LogSource; title: string };

const LIST: Mode = { kind: 'list' };

const TONE_COLOR: Record<Tone, Seg['color']> = { info: 'gray', ok: 'green', warn: 'yellow', error: 'red' };

export interface AppProps {
  actions: Actions;
  /** The first view, loaded before the screen opens so the list shows at once. */
  initial?: View;
  /** How often the list refreshes (ms); 0 turns it off. */
  refreshMs?: number;
  options?: Partial<RowOptions>;
  /** A fixed size (used by tests); otherwise the terminal's size. */
  size?: { columns: number; rows: number };
  /** Resolves to a newer version on npm, if the user turned the update check on. */
  checkUpdate?: () => Promise<string | null>;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function StyledLine({ line, inverse }: { line: Line; inverse?: boolean }) {
  return (
    <Text wrap="truncate-end" inverse={inverse}>
      {line.length === 0
        ? ' '
        : line.map((seg, i) => (
            <Text key={i} color={seg.color} bold={seg.bold}>
              {seg.text}
            </Text>
          ))}
    </Text>
  );
}

function Dialog(props: { width: number; title: string; lines: string[]; keys: string; tone: Tone }) {
  const border = props.tone === 'error' ? 'red' : props.tone === 'warn' ? 'yellow' : 'cyan';
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={border} width={props.width} paddingX={1}>
      <Text bold wrap="truncate-end">
        {props.title}
      </Text>
      {props.lines.map((l, i) => (
        <Text key={i} wrap="truncate-end">
          {l || ' '}
        </Text>
      ))}
      <Text> </Text>
      <Text color="cyan" wrap="truncate-end">
        {props.keys}
      </Text>
    </Box>
  );
}

/** Rows a dialog takes: border, title, its lines, a blank line and the keys. */
const dialogHeight = (lines: string[]) => lines.length + 5;

const HELP: [string, string][] = [
  ['↑ ↓  PgUp PgDn  Home End', 'move'],
  ['o  or  Enter', 'open in the browser (localhost only)'],
  ['k', 'kill: stop the process and what started it (asks first)'],
  ['r', 'restart: run the captured command again in its folder (asks first)'],
  ['l', 'follow logs (Docker containers and processes PortWrangler started)'],
  ['c', 'copy the URL (or connection string, e.g. postgresql://...)'],
  ['/', 'filter by name, port, project, branch or folder'],
  ['g', 'group by project, or one list sorted by port'],
  ['f', 'show only what is probably forgotten'],
  ['a', 'also show desktop apps and system processes (read-only)'],
  ['q  Esc  Ctrl+C', 'quit'],
];

function HelpView({ width, height }: { width: number; height: number }) {
  const lines: Line[] = [
    [{ text: 'PortWrangler keys', bold: true }],
    [],
    ...HELP.map(([k, d]): Line => [{ text: `  ${k.padEnd(26)}`, color: 'cyan' }, { text: d }]),
    [],
    [{ text: 'Nothing is ever stopped without asking. Other users’ and system processes are read-only.' }],
    [{ text: 'PortWrangler never uses sudo and makes no network calls except opening your localhost URLs' }],
    [
      {
        text: '(and, only if you turn it on, a daily npm version check: portwrangler config update-check on).',
      },
    ],
    [],
    [{ text: 'Press any key to go back.', color: 'gray' }],
  ];
  return (
    <Box flexDirection="column" width={width} height={height}>
      {lines.slice(0, height).map((l, i) => (
        <StyledLine key={i} line={fitLine(l, width)} />
      ))}
    </Box>
  );
}

const MAX_LOG_LINES = 5000;

function LogsView(props: {
  actions: Actions;
  source: LogSource;
  title: string;
  width: number;
  height: number;
  onClose: () => void;
}) {
  const { actions, source, width, height, onClose } = props;
  const [log, setLog] = useState<{ lines: string[]; partial: string }>({ lines: [], partial: '' });
  const [ended, setEnded] = useState<string>();
  /** Lines scrolled up from the bottom; 0 follows new output. */
  const [back, setBack] = useState(0);

  useEffect(() => {
    const follower = actions.follow(
      source,
      (chunk) =>
        setLog((prev) => {
          const parts = (prev.partial + chunk).split('\n');
          const partial = parts.pop() ?? '';
          const lines = prev.lines.concat(parts.map(cleanLogLine));
          return { lines: lines.length > MAX_LOG_LINES ? lines.slice(-MAX_LOG_LINES) : lines, partial };
        }),
      (msg) => setEnded(msg),
    );
    return () => follower.stop();
  }, [actions, source]);

  const all = log.partial ? [...log.lines, cleanLogLine(log.partial)] : log.lines;
  const bodyHeight = Math.max(1, height - 2);
  const maxBack = Math.max(0, all.length - bodyHeight);
  const offset = Math.min(back, maxBack);

  useInput((input, key) => {
    if (key.escape || input === 'q' || input === 'l') onClose();
    else if (key.upArrow) setBack(Math.min(maxBack, offset + 1));
    else if (key.downArrow) setBack(Math.max(0, offset - 1));
    else if (key.pageUp) setBack(Math.min(maxBack, offset + bodyHeight - 1));
    else if (key.pageDown) setBack(Math.max(0, offset - bodyHeight + 1));
    else if (key.home) setBack(maxBack);
    else if (key.end) setBack(0);
  });

  const end = all.length - offset;
  const visible = all.slice(Math.max(0, end - bodyHeight), end);
  const where = source.kind === 'docker' ? `docker logs ${source.name}` : tildify(source.path);
  const header: Line = [
    { text: `Logs: ${props.title}`, bold: true },
    { text: `  ${where}`, color: 'gray' },
  ];
  const footer: Line = ended
    ? [
        { text: `${ended}  `, color: 'yellow' },
        { text: 'Esc back', color: 'cyan' },
      ]
    : [
        {
          text: offset ? `Scrolled up ${offset} lines · End follows new output` : 'Following new output',
          color: 'gray',
        },
        { text: '   ↑↓ PgUp PgDn scroll · Esc back', color: 'cyan' },
      ];
  return (
    <Box flexDirection="column" width={width} height={height}>
      <StyledLine line={fitLine(header, width)} />
      <Box flexDirection="column" height={bodyHeight}>
        {visible.length === 0 ? (
          <Text color="gray">{ended ? ' ' : 'Waiting for output…'}</Text>
        ) : (
          visible.map((l, i) => (
            <Text key={i} wrap="truncate-end">
              {l || ' '}
            </Text>
          ))
        )}
      </Box>
      <StyledLine line={fitLine(footer, width)} />
    </Box>
  );
}

export function App({ actions, initial, refreshMs = 2000, options, size, checkUpdate }: AppProps) {
  const { exit } = useApp();
  const win = useWindowSize();
  // One column spare: some terminals wrap a line that fills the last column.
  const width = Math.max(40, (size?.columns ?? win.columns) - 1);
  const height = Math.max(12, size?.rows ?? win.rows);

  const [view, setView] = useState<View | undefined>(initial);
  const [loadError, setLoadError] = useState<string>();
  const [opts, setOpts] = useState<RowOptions>({
    filter: '',
    grouped: true,
    showAll: false,
    forgottenOnly: false,
    ...options,
  });
  const [mode, setMode] = useState<Mode>(LIST);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(() =>
    initial?.overview.warnings[0] ? { text: `Note: ${initial.overview.warnings[0]}`, tone: 'warn' } : null,
  );
  const lastIndex = useRef(0);
  const topRef = useRef(0);
  const [update, setUpdate] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    checkUpdate?.()
      .then((v) => live && setUpdate(v))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [checkUpdate]);

  const refresh = useCallback(async () => {
    try {
      setView(await actions.load());
      setLoadError(undefined);
    } catch (err) {
      setLoadError(message(err));
    }
  }, [actions]);

  useEffect(() => {
    if (!initial) void refresh();
  }, []); // Only on mount.

  // Refresh every few seconds, but not while a dialog or the logs are open.
  const live = mode.kind === 'list' || mode.kind === 'filter' || mode.kind === 'help';
  useEffect(() => {
    if (!live || refreshMs <= 0) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await refresh();
      if (!cancelled) timer = setTimeout(tick, refreshMs);
    };
    timer = setTimeout(tick, refreshMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [live, refresh, refreshMs]);

  // Status messages fade after a while.
  useEffect(() => {
    if (!status || status.tone === 'error') return;
    const t = setTimeout(() => setStatus(null), 8000);
    return () => clearTimeout(t);
  }, [status]);

  const rows = useMemo(() => (view ? buildRows(view.overview, opts) : []), [view, opts]);
  const t = useMemo(() => (view ? totals(view, opts.showAll) : undefined), [view, opts.showAll]);
  let selected = selectedKey ? rows.findIndex((r) => r.key === selectedKey) : -1;
  if (selected < 0 || rows[selected]?.kind !== 'service') {
    selected = moveSelection(rows, Math.min(lastIndex.current, Math.max(0, rows.length - 1)), 0);
  }
  lastIndex.current = Math.max(0, selected);
  const selectedRow = selected >= 0 ? rows[selected] : undefined;
  const current: Service | undefined = selectedRow?.kind === 'service' ? selectedRow.service : undefined;

  const flash = (text: string, tone: Tone = 'info') => setStatus({ text, tone });
  /** Changes what the list shows; if the selected row disappears, the first row is selected. */
  const changeOpts = (f: (o: RowOptions) => RowOptions) => {
    lastIndex.current = 0;
    setOpts(f);
  };
  const select = (index: number) => {
    const row = rows[index];
    if (row) setSelectedKey(row.key);
  };

  const afterStop = (plan: StopPlan, result: StopResult, force: boolean, restart?: RestartPlan) => {
    const name = plan.service.name;
    switch (result.status) {
      case 'stopped':
        setMode(LIST);
        flash(
          `Stopped ${name}${plan.freesBytes ? `, about ${humanBytes(plan.freesBytes)} freed` : ''}.`,
          'ok',
        );
        void refresh();
        return;
      case 'still-running':
        if (!force) {
          const forceMode: Mode = { kind: 'force', stop: plan, remaining: result.remaining.length };
          if (restart) forceMode.restart = restart;
          setMode(forceMode);
        } else {
          setMode({
            kind: 'notice',
            tone: 'error',
            title: `${name} is still running`,
            lines: [
              `${result.remaining.length} process(es) did not exit even after SIGKILL.`,
              'They may be stuck in the kernel (for example on a disk or network mount).',
            ],
          });
        }
        void refresh();
        return;
      case 'changed':
      case 'failed':
        setMode({
          kind: 'notice',
          tone: 'error',
          title: `${name} was not stopped`,
          lines: [result.reason],
        });
        void refresh();
        return;
    }
  };

  const runStop = async (plan: StopPlan, force: boolean) => {
    setMode({ kind: 'busy', text: `${force ? 'Force-stopping' : 'Stopping'} ${plan.service.name}…` });
    let result: StopResult;
    try {
      result = await actions.stop(plan, force);
    } catch (err) {
      result = { status: 'failed', reason: message(err) };
    }
    afterStop(plan, result, force);
  };

  const runRestart = async (plan: RestartPlan, force: boolean) => {
    setMode({ kind: 'busy', text: `Restarting ${plan.service.name}…` });
    let result: RestartResult;
    try {
      result = await actions.restart(plan, force);
    } catch (err) {
      result = { status: 'failed', reason: message(err) };
    }
    if (result.status === 'started') {
      setMode(LIST);
      flash(
        `Started "${plan.commandText}" again (pid ${result.pid}). It shows up once it is listening; l follows its logs.`,
        'ok',
      );
      void refresh();
    } else if (result.status === 'restarted') {
      setMode(LIST);
      flash(`Restarted ${plan.service.name}.`, 'ok');
      void refresh();
    } else if (plan.stop) {
      afterStop(plan.stop, result, force, plan);
    } else {
      setMode({ kind: 'notice', tone: 'error', title: `${plan.service.name} was not restarted`, lines: [] });
    }
  };

  const askStop = (s: Service) => {
    const res = actions.planStop(s, view!);
    if (!res.ok) {
      setMode({
        kind: 'notice',
        tone: 'warn',
        title: `PortWrangler will not stop ${s.name}`,
        lines: [res.reason, ...(res.hint ? [res.hint] : [])],
      });
      return;
    }
    setMode({ kind: 'confirm-stop', plan: res.plan });
  };

  const askRestart = async (s: Service) => {
    setMode({ kind: 'busy', text: `Checking how ${s.name} was started…` });
    try {
      const res = await actions.planRestart(s, view!);
      if (!res.ok) {
        setMode({
          kind: 'notice',
          tone: 'warn',
          title: `PortWrangler cannot restart ${s.name}`,
          lines: [res.reason, ...(res.hint ? [res.hint] : [])],
        });
        return;
      }
      setMode({ kind: 'confirm-restart', plan: res.plan });
    } catch (err) {
      setMode({ kind: 'notice', tone: 'error', title: `Cannot restart ${s.name}`, lines: [message(err)] });
    }
  };

  const open = async (s: Service) => {
    const ep = primaryEndpoint(s);
    if (!ep) return flash(`${s.name} has no port to open.`, 'warn');
    if (!ep.web) return flash(`${s.name} is not a web server. Press c to copy ${ep.url}.`, 'warn');
    try {
      await actions.open(ep.url);
      flash(`Opened ${ep.url}`, 'ok');
    } catch (err) {
      flash(message(err), 'error');
    }
  };

  const copy = async (s: Service) => {
    const ep = primaryEndpoint(s);
    if (!ep) return flash(`${s.name} has no port.`, 'warn');
    try {
      const how = await actions.copy(ep.url);
      flash(`Copied ${ep.url}${how.startsWith('terminal') ? ' (through the terminal)' : ''}`, 'ok');
    } catch (err) {
      flash(`Could not copy: ${message(err)}`, 'error');
    }
  };

  const logs = (s: Service) => {
    const src = actions.logSource(s, view!);
    if (src) {
      setMode({ kind: 'logs', source: src, title: s.name });
      return;
    }
    setMode({
      kind: 'notice',
      tone: 'info',
      title: `No logs for ${s.name}`,
      lines: [
        'PortWrangler shows logs for Docker containers and for processes it started itself.',
        'This one writes to the terminal it was started in, which other programs cannot read.',
        ...(s.actionable && !s.supervisor
          ? ['Restart it with r and its output is captured from then on.']
          : []),
      ],
    });
  };

  // Layout: header, list, then the details panel and footer (or a dialog).
  const dialog: { title: string; lines: string[]; keys: string; tone: Tone } | null = (() => {
    switch (mode.kind) {
      case 'confirm-stop':
        return {
          title: `${mode.plan.title}?`,
          lines: mode.plan.details,
          keys: 'y stop   n cancel',
          tone: 'warn',
        };
      case 'confirm-restart':
        return {
          title: `${mode.plan.title}?`,
          lines: mode.plan.details,
          keys: 'y restart   n cancel',
          tone: 'warn',
        };
      case 'force':
        return {
          title: `${mode.stop.service.name} did not stop within 5 seconds`,
          lines: [
            `${mode.remaining} process(es) are still running after SIGTERM.`,
            'Force-stopping (SIGKILL) ends them at once, without letting them clean up.',
          ],
          keys: `y force stop${mode.restart ? ' and restart' : ''}   n leave it running`,
          tone: 'error',
        };
      case 'notice':
        return { title: mode.title, lines: mode.lines, keys: 'Press any key', tone: mode.tone };
      default:
        return null;
    }
  })();

  const bottomHeight = dialog ? dialogHeight(dialog.lines) : 6;
  const listHeight = Math.max(3, height - 1 - bottomHeight);

  useInput(
    (input, key) => {
      switch (mode.kind) {
        case 'busy':
          return;
        case 'help':
        case 'notice':
          setMode(LIST);
          return;
        case 'confirm-stop':
          if (input === 'y' || input === 'Y') void runStop(mode.plan, false);
          else if (input === 'n' || input === 'N' || input === 'q' || key.escape) {
            setMode(LIST);
            flash('Nothing was stopped.');
          }
          return;
        case 'confirm-restart':
          if (input === 'y' || input === 'Y') void runRestart(mode.plan, false);
          else if (input === 'n' || input === 'N' || input === 'q' || key.escape) {
            setMode(LIST);
            flash('Nothing was restarted.');
          }
          return;
        case 'force':
          if (input === 'y' || input === 'Y') {
            if (mode.restart) void runRestart(mode.restart, true);
            else void runStop(mode.stop, true);
          } else if (input === 'n' || input === 'N' || input === 'q' || key.escape) {
            setMode(LIST);
            flash(`${mode.stop.service.name} was left running.`, 'warn');
            void refresh();
          }
          return;
        case 'filter':
          if (key.escape) {
            changeOpts((o) => ({ ...o, filter: '' }));
            setMode(LIST);
          } else if (key.return) setMode(LIST);
          else if (key.backspace || key.delete) changeOpts((o) => ({ ...o, filter: o.filter.slice(0, -1) }));
          else if (key.upArrow) select(moveSelection(rows, selected, -1));
          else if (key.downArrow) select(moveSelection(rows, selected, 1));
          else if (input && !key.ctrl && !key.meta && !key.tab) {
            changeOpts((o) => ({ ...o, filter: o.filter + input.replace(/[\r\n\t]/g, ' ') }));
          }
          return;
        case 'logs':
          return; // LogsView handles its own keys.
        case 'list':
          break;
      }

      const page = Math.max(1, listHeight - 1);
      if (key.upArrow) select(moveSelection(rows, selected, -1));
      else if (key.downArrow) select(moveSelection(rows, selected, 1));
      else if (key.pageUp) select(moveSelection(rows, selected, -page));
      else if (key.pageDown) select(moveSelection(rows, selected, page));
      else if (key.home) select(moveSelection(rows, 0, 0));
      else if (key.end) select(moveSelection(rows, rows.length - 1, 0));
      else if (input === 'q') exit();
      else if (key.escape) {
        if (opts.filter || opts.forgottenOnly)
          changeOpts((o) => ({ ...o, filter: '', forgottenOnly: false }));
        else exit();
      } else if (input === '/') setMode({ kind: 'filter' });
      else if (input === '?') setMode({ kind: 'help' });
      else if (input === 'g') changeOpts((o) => ({ ...o, grouped: !o.grouped }));
      else if (input === 'a') changeOpts((o) => ({ ...o, showAll: !o.showAll }));
      else if (input === 'f') changeOpts((o) => ({ ...o, forgottenOnly: !o.forgottenOnly }));
      else if (current && view) {
        if (input === 'o' || key.return) void open(current);
        else if (input === 'k') askStop(current);
        else if (input === 'r') void askRestart(current);
        else if (input === 'l') logs(current);
        else if (input === 'c') void copy(current);
      }
    },
    { isActive: mode.kind !== 'logs' },
  );

  if (mode.kind === 'logs') {
    return (
      <LogsView
        actions={actions}
        source={mode.source}
        title={mode.title}
        width={width}
        height={height}
        onClose={() => {
          setMode(LIST);
          void refresh();
        }}
      />
    );
  }

  if (mode.kind === 'help') {
    return <HelpView width={width} height={height} />;
  }

  const header: Line = [{ text: ' PortWrangler ', bold: true, color: 'cyan' }];
  if (t) {
    header.push({
      text: ` ${t.services} service${t.services === 1 ? '' : 's'} · ${t.projects} project${t.projects === 1 ? '' : 's'}`,
      color: 'gray',
    });
    if (t.forgotten)
      header.push({
        text: ` · ⚠ ${t.forgotten} probably forgotten (${humanBytes(t.forgottenBytes)})`,
        color: 'yellow',
      });
  } else {
    header.push({ text: loadError ? ` ${loadError}` : ' Looking at your ports…', color: 'gray' });
  }
  const flags = [
    opts.filter ? `filter: ${opts.filter}` : '',
    opts.forgottenOnly ? 'forgotten only' : '',
    opts.grouped ? '' : 'by port',
    opts.showAll ? 'showing all' : '',
  ].filter(Boolean);
  const right = `${flags.join(' · ')}${flags.length ? '   ' : ''}? help `;
  const newer = update ? `${update} available   ` : '';
  const used = header.reduce((n, s) => n + s.text.length, 0);
  header.push(
    { text: ' '.repeat(Math.max(1, width - used - newer.length - right.length)) },
    { text: newer, color: 'green' },
    { text: right, color: 'gray' },
  );

  const top = scrollFor(selected, topRef.current, listHeight, rows.length);
  topRef.current = top;
  const shown = rows.slice(top, top + listHeight);
  const empty: string[] = [];
  if (view && rows.length === 0) {
    if (opts.filter) empty.push(`Nothing matches "${opts.filter}". Esc clears the filter.`);
    else if (opts.forgottenOnly) empty.push('Nothing looks forgotten. Press f to show everything.');
    else empty.push('Nothing is listening on any port you can manage.');
    if (!opts.showAll && t && t.hidden) {
      empty.push(`${t.hidden} more from desktop apps and the system: press a to show them.`);
    }
  }

  const keysLine: Line =
    mode.kind === 'filter'
      ? [
          { text: '/ ', color: 'cyan' },
          { text: `${opts.filter}▌`, bold: true },
          { text: '   Enter keep · Esc clear', color: 'gray' },
        ]
      : current && !current.actionable
        ? [
            { text: 'read-only   ', color: 'gray' },
            { text: 'o open  c copy  / filter  g group  a all  ? help  q quit', color: 'cyan' },
          ]
        : [
            {
              text: 'o open  k kill  r restart  l logs  c copy  / filter  g group  f forgotten  ? help  q quit',
              color: 'cyan',
            },
          ];
  const statusLine: Line =
    mode.kind === 'busy'
      ? [{ text: mode.text, color: 'yellow' }]
      : status
        ? [{ text: status.text, color: TONE_COLOR[status.tone] }]
        : [];

  return (
    <Box flexDirection="column" width={width} height={height}>
      <StyledLine line={fitLine(header, width)} inverse />
      <Box flexDirection="column" height={listHeight}>
        {empty.length
          ? empty.map((e, i) => (
              <StyledLine key={i} line={fitLine([{ text: `  ${e}`, color: 'gray' }], width)} />
            ))
          : shown.map((r, i) =>
              r.kind === 'group' ? (
                <StyledLine key={r.key} line={groupLine(r.group, r.count, width, r.memoryBytes)} />
              ) : (
                <StyledLine
                  key={r.key}
                  inverse={top + i === selected}
                  line={serviceLine(r.service, width, {
                    selected: top + i === selected,
                    managed: !!view?.managed.has(r.service.id),
                    ...(opts.grouped ? {} : { groupLabel: r.group.name }),
                  })}
                />
              ),
            )}
      </Box>
      {dialog ? (
        <Dialog width={width} {...dialog} />
      ) : (
        <Box flexDirection="column">
          <StyledLine line={fitLine([{ text: '─'.repeat(width), color: 'gray' }], width)} />
          {(current
            ? detailLines(current, width, view?.managed.get(current.id))
            : [[], [], []].map((l) => fitLine(l, width))
          ).map((l, i) => (
            <StyledLine key={i} line={l} />
          ))}
          <StyledLine line={fitLine(statusLine, width)} />
          <StyledLine line={fitLine(keysLine, width)} />
        </Box>
      )}
    </Box>
  );
}

/** Mounts the screen (kept here so the JSX runtime is bundled with the component). */
/**
 * Opens the screen. Only called when stdin and stdout are terminals, so Ink must draw it even
 * when a CI variable is set (left over in a dev container, or a recording on a CI runner):
 * otherwise Ink would draw nothing until the screen closed.
 */
export function mountApp(props: AppProps, options: RenderOptions) {
  return render(<App {...props} />, { interactive: true, ...options });
}
