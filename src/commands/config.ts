import { c, tildify } from '../format.js';
import { readSettings, settingsPath, writeSettings } from '../settings.js';
import { REGISTRY_URL, readUpdateCache } from '../update-check.js';

const say = (l = '') => process.stdout.write(`${l}\n`);

const KEYS = ['update-check'] as const;

function show(): void {
  const s = readSettings();
  say(c.bold(`Settings`) + c.gray(`  (${tildify(settingsPath())})`));
  if (s.updateCheck) {
    const cache = readUpdateCache();
    const last = cache
      ? ` Last checked ${new Date(cache.checkedAt).toISOString().slice(0, 10)}: ${cache.latest}.`
      : '';
    say(
      `  update-check  ${c.green('on')}   Asks ${new URL(REGISTRY_URL).host} once a day for a newer version.${last}`,
    );
  } else {
    say(
      `  update-check  off  PortWrangler makes no network calls. Turn on with: portwrangler config update-check on`,
    );
  }
}

/** `portwrangler config [key] [value]`: shows or changes a setting. */
export async function configCommand(key?: string, value?: string): Promise<number> {
  if (key === undefined) {
    show();
    return 0;
  }
  if (!KEYS.includes(key as (typeof KEYS)[number])) {
    say(`Unknown setting "${key}". Settings: ${KEYS.join(', ')}.`);
    return 2;
  }
  if (value === undefined) {
    show();
    return 0;
  }
  const on = /^(on|true|yes|1)$/i.test(value);
  const off = /^(off|false|no|0)$/i.test(value);
  if (!on && !off) {
    say(`update-check takes on or off, not "${value}".`);
    return 2;
  }
  writeSettings({ ...readSettings(), updateCheck: on });
  say(
    on
      ? `Update check is on: the interactive screen asks ${new URL(REGISTRY_URL).host} once a day for a newer version.`
      : 'Update check is off: PortWrangler makes no network calls.',
  );
  return 0;
}
