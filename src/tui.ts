import { defaultActions, loadView, type LoadOptions } from './ui/actions.js';
import { newerVersion } from './update-check.js';
import { VERSION } from './version.js';

/** Opens the interactive screen. The first snapshot is taken while Ink and React load. */
export async function runTui(opts: LoadOptions & { all: boolean }): Promise<void> {
  const [initial, { mountApp }] = await Promise.all([loadView(opts), import('./ui/App.js')]);
  const app = mountApp(
    {
      actions: defaultActions(opts),
      initial,
      options: { showAll: opts.all },
      // Does nothing (and no network) unless the user ran `portwrangler config update-check on`.
      checkUpdate: () => newerVersion(VERSION),
    },
    { alternateScreen: true, exitOnCtrlC: true },
  );
  await app.waitUntilExit();
}
