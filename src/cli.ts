import { Command } from 'commander';
import { takeSnapshot } from './discovery/index.js';
import { ToolMissingError } from './exec.js';
import { buildProcessEntries } from './model.js';
import { VERSION } from './version.js';

const program = new Command();

program
  .name('portwrangler')
  .description('See and control everything running on your localhost ports')
  .version(VERSION, '-v, --version');

program
  .command('list')
  .description('List listening ports')
  .option('--json', 'machine-readable output')
  .action(async (opts: { json?: boolean }) => {
    const snapshot = await takeSnapshot();
    const entries = buildProcessEntries(snapshot);
    if (opts.json) {
      process.stdout.write(
        JSON.stringify(
          { schemaVersion: 1, platform: snapshot.platform, entries, warnings: snapshot.warnings },
          null,
          2,
        ) + '\n',
      );
      return;
    }
    for (const e of entries) {
      const ports = e.ports.map((p) => `:${p.port}`).join(', ');
      console.log(`${ports.padEnd(18)} ${e.name}${e.pid ? ` (pid ${e.pid})` : ''}`);
    }
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  if (err instanceof ToolMissingError) {
    console.error(`portwrangler: ${err.message}`);
  } else {
    console.error(`portwrangler: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exitCode = 1;
});
