import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Where PortWrangler keeps its own files (the list of processes it started and
 * their logs). Nothing here ever leaves the machine.
 *   macOS:   ~/Library/Application Support/portwrangler
 *   Linux:   $XDG_STATE_HOME/portwrangler (default ~/.local/state/portwrangler)
 *   Windows: %LOCALAPPDATA%\portwrangler
 * PORTWRANGLER_HOME overrides all of them (used by tests).
 */
export function stateDir(): string {
  if (process.env.PORTWRANGLER_HOME) return process.env.PORTWRANGLER_HOME;
  const home = homedir();
  switch (process.platform) {
    case 'darwin':
      return join(home, 'Library', 'Application Support', 'portwrangler');
    case 'win32':
      return join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'portwrangler');
    default:
      return join(process.env.XDG_STATE_HOME ?? join(home, '.local', 'state'), 'portwrangler');
  }
}

export function logsDir(): string {
  return join(stateDir(), 'logs');
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** A process PortWrangler started (with `run` or a restart), so it can show its logs and restart it exactly. */
export interface ManagedEntry {
  pid: number;
  /** Start time as the OS reports it, to tell this process from a later one with the same pid. */
  startedAt: string;
  argv: string[];
  cwd: string;
  logFile: string;
  /** Short label used in the log file name and messages. */
  name: string;
  createdAt: number;
}

interface RegistryFile {
  version: 1;
  entries: ManagedEntry[];
}

function registryPath(): string {
  return join(stateDir(), 'managed.json');
}

export function readRegistry(): ManagedEntry[] {
  try {
    const data = JSON.parse(readFileSync(registryPath(), 'utf8')) as Partial<RegistryFile>;
    return Array.isArray(data.entries) ? data.entries.filter((e) => typeof e?.pid === 'number') : [];
  } catch {
    return [];
  }
}

function writeRegistry(entries: ManagedEntry[]): void {
  ensureDir(stateDir());
  const file = registryPath();
  const tmp = `${file}.${process.pid}.tmp`;
  const body: RegistryFile = { version: 1, entries };
  writeFileSync(tmp, JSON.stringify(body, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * Adds an entry and drops the ones whose process has exited. `isAlive` decides
 * that (given pid and start time) so tests and platforms can plug in their own check.
 */
export function addManaged(entry: ManagedEntry, isAlive: (e: ManagedEntry) => boolean): void {
  const kept = readRegistry().filter((e) => e.pid !== entry.pid && isAlive(e));
  writeRegistry([...kept, entry]);
}

/** Forgets a process (it exited). */
export function removeManaged(pid: number): void {
  const entries = readRegistry();
  const kept = entries.filter((e) => e.pid !== pid);
  if (kept.length !== entries.length) writeRegistry(kept);
}

/** Finds the registry entry for a running process, matching pid and start time. */
export function findManaged(pid: number, startedAt: string | undefined): ManagedEntry | undefined {
  if (!startedAt) return undefined;
  return readRegistry().find((e) => e.pid === pid && e.startedAt === startedAt);
}

const MAX_LOG_BYTES = 10 * 1024 * 1024;

/** A log file path for a new process; rotates an existing file that grew too big. */
export function logFileFor(name: string): string {
  ensureDir(logsDir());
  const safe =
    name
      .replace(/[^\w.@-]+/g, '-')
      .replace(/\.{2,}/g, '.')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 60) || 'process';
  const file = join(logsDir(), `${safe}.log`);
  try {
    if (existsSync(file) && statSync(file).size > MAX_LOG_BYTES) renameSync(file, `${file}.1`);
  } catch {
    /* rotation is best effort */
  }
  return file;
}
