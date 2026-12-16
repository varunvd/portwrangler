import { Command, InvalidArgumentError } from 'commander';
import { takeSnapshot } from './discovery/index.js';
import { ToolMissingError } from './exec.js';
import { renderOverview } from './render/text.js';
import { DEFAULT_IDLE_HOURS, buildOverview } from './services.js';
import { VERSION } from './version.js';

function hours(v: string): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new InvalidArgumentError('must be a positive number of hours');
  return n;
}

interface ListOptions {
  json?: boolean;
  all?: boolean;
  docker: boolean;
  idleHours: number;
}

async function printList(opts: ListOptions): Promise<void> {
  const snapshot = await takeSnapshot({ docker: opts.docker });
  const overview = await buildOverview(snapshot, { idleHours: opts.idleHours });
  if (opts.json) {
    const groups = overview.groups.filter((g) => opts.all || !g.hiddenByDefault);
    process.stdout.write(
      JSON.stringify(
        {
          schemaVersion: 1,
          generatedAt: new Date(overview.takenAt).toISOString(),
          platform: overview.platform,
          docker: overview.docker,
          groups,
          warnings: overview.warnings,
        },
        null,
        2,
      ) + '\n',
    );
    return;
  }
  process.stdout.write(renderOverview(overview, { all: opts.all }));
}

const program = new Command();

program
  .name('portwrangler')
  .description('See and control everything running on your localhost ports')
  .version(VERSION, '-v, --version')
  // Options given before a subcommand belong to the main screen; "list --all" stays list's own.
  .enablePositionalOptions()
  .option('-a, --all', 'include desktop apps and system processes')
  .option('--no-docker', 'skip Docker containers')
  .option(
    '--idle-hours <hours>',
    'how long a quiet service runs before it counts as forgotten',
    hours,
    DEFAULT_IDLE_HOURS,
  )
  .action(async (opts: ListOptions) => {
    // The interactive screen needs a terminal; piped or redirected, print the list instead.
    if (process.stdout.isTTY && process.stdin.isTTY) {
      const { runTui } = await import('./tui.js');
      await runTui({ docker: opts.docker, idleHours: opts.idleHours, all: !!opts.all });
    } else {
      await printList(opts);
    }
  });

program
  .command('list')
  .description('List everything listening on a port, grouped by project')
  .option('--json', 'machine-readable output')
  .option('-a, --all', 'include desktop apps and system processes')
  .option('--no-docker', 'skip Docker containers')
  .option(
    '--idle-hours <hours>',
    'how long a quiet service runs before it counts as forgotten',
    hours,
    DEFAULT_IDLE_HOURS,
  )
  .action(printList);

program.parseAsync(process.argv).catch((err: unknown) => {
  if (err instanceof ToolMissingError) {
    console.error(`portwrangler: ${err.message}`);
  } else {
    console.error(`portwrangler: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exitCode = 1;
});
