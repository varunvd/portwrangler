import { defaultActions, loadView, type LoadOptions } from './ui/actions.js';

/** Opens the interactive screen. The first snapshot is taken while Ink and React load. */
export async function runTui(opts: LoadOptions & { all: boolean }): Promise<void> {
  const [initial, { mountApp }] = await Promise.all([loadView(opts), import('./ui/App.js')]);
  const app = mountApp(
    { actions: defaultActions(opts), initial, options: { showAll: opts.all } },
    { alternateScreen: true, exitOnCtrlC: true },
  );
  await app.waitUntilExit();
}
