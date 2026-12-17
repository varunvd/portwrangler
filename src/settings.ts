import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from './state.js';

/** The user's settings, kept in config.json in PortWrangler's state folder. */
export interface Settings {
  /** Ask npm once a day whether a newer version exists. Off unless the user turns it on. */
  updateCheck: boolean;
}

export const DEFAULT_SETTINGS: Settings = { updateCheck: false };

export function settingsPath(): string {
  return join(stateDir(), 'config.json');
}

export function readSettings(): Settings {
  try {
    const raw = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Partial<Settings>;
    // Anything but an explicit true keeps the check off.
    return { updateCheck: raw.updateCheck === true };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function writeSettings(settings: Settings): void {
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const file = settingsPath();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}
