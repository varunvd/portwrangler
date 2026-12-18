import { homedir } from 'node:os';

export function humanDuration(sec: number): string {
  if (sec < 60) return `${Math.max(0, Math.round(sec))}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

export function humanBytes(bytes: number | undefined): string {
  if (bytes === undefined) return '';
  // The unit is chosen after rounding, so 1023.6 MB reads "1.0 GB" and not "1024 MB".
  const kb = Math.max(0, Math.round(bytes / 1024));
  if (kb < 1024) return `${kb} KB`;
  const mb = bytes / (1024 * 1024);
  if (mb < 9.95) return `${mb.toFixed(1)} MB`;
  if (Math.round(mb) < 1024) return `${Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

/** Replaces the home folder with "~". */
export function tildify(path: string, home = homedir()): string {
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
}

/** Replaces the home folder with "~" in a command line, wherever an argument starts with it. For display only. */
/** "running 2h, no open connections" -> "Running 2h, no open connections." */
export function sentence(text: string): string {
  const t = text.trim();
  if (!t) return t;
  return `${t[0]!.toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}`;
}

export function tildifyCommand(command: string, home = homedir()): string {
  if (!home || home.length < 2) return command;
  const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return command.replace(new RegExp(`(^|[\\s="'])${escaped}(?=[/\\\\\\s"']|$)`, 'g'), '$1~');
}

/** "up 2d 3h (healthy)" for a running container, the same way as for processes; otherwise Docker's own status. */
export function containerStatus(status: string, uptimeSec: number | undefined): string {
  if (uptimeSec === undefined || !/^Up\b/.test(status) || /\(paused\)/i.test(status)) return status;
  const health = /\((healthy|unhealthy|health: starting)\)/.exec(status)?.[1];
  return `up ${humanDuration(uptimeSec)}${health ? ` (${health})` : ''}`;
}

export function truncate(s: string, max: number): string {
  if (max <= 1) return s.slice(0, Math.max(0, max));
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

const useColor = () =>
  !process.env.NO_COLOR &&
  (process.env.FORCE_COLOR ? process.env.FORCE_COLOR !== '0' : process.stdout.isTTY === true);

const wrap = (open: number, close: number) => (s: string) =>
  useColor() ? `\x1b[${open}m${s}\x1b[${close}m` : s;

export const c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  gray: wrap(90, 39),
};
