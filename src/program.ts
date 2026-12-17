import { Command, InvalidArgumentError, Option } from 'commander';
import { DEFAULT_IDLE_HOURS } from './services.js';
import { VERSION } from './version.js';

function hours(v: string): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new InvalidArgumentError('must be a positive number of hours');
  return n;
}

function portNumber(v: string): number {
  const m = /^:?(\d{1,5})$/.exec(v.trim());
  const n = m ? Number(m[1]) : NaN;
  if (!(n >= 1 && n <= 65535)) throw new InvalidArgumentError('must be a port number from 1 to 65535');
  return n;
}

interface Common {
  all?: boolean;
  docker: boolean;
  idleHours: number;
}

const idleOption = () =>
  new Option('--idle-hours <hours>', 'how long a quiet service runs before it counts as forgotten')
    .argParser(hours)
    .default(DEFAULT_IDLE_HOURS);

/** The command line: `portwrangler [port]`, `list`, `run`, `clean` and `config`. */
export function createProgram(): Command {
  const program = new Command();

  program
    .name('portwrangler')
    .description('See and control everything running on your localhost ports')
    .version(VERSION, '-v, --version')
    // Options given before a subcommand belong to the main screen; "list --all" stays list's own.
    .enablePositionalOptions()
    .argument('[port]', 'show what is on this port, e.g. 3000')
    .option('-a, --all', 'include desktop apps and system processes')
    .option('--no-docker', 'skip Docker containers')
    .addOption(idleOption())
    .option('-k, --kill', 'with a port: stop what is on it (asks first)')
    .option('-o, --open', 'with a port: open it in the browser')
    .option('-y, --yes', 'with --kill: do not ask first (for scripts)')
    .option('--force', 'with --kill: send SIGKILL if it ignores SIGTERM for 5 seconds')
    .option('--json', 'machine-readable output')
    .addHelpText(
      'after',
      `
Examples:
  portwrangler                      the interactive list (in a terminal)
  portwrangler 3000                 what is on port 3000, with one key to open, kill or copy
  portwrangler run -- npm run dev   run a command; if its port is busy, choose what to do
  portwrangler clean                pick forgotten servers and stop them
  portwrangler list --json          the list as JSON, for scripts`,
    )
    .action(
      async (
        portArg: string | undefined,
        opts: Common & { kill?: boolean; open?: boolean; yes?: boolean; force?: boolean; json?: boolean },
      ) => {
        if (portArg !== undefined) {
          const { parsePortArg, portCommand } = await import('./commands/port.js');
          const port = parsePortArg(portArg);
          if (port === null) {
            console.error(
              /^:?\d+$/.test(portArg)
                ? `portwrangler: ${portArg} is not a valid port. Ports go from 1 to 65535.`
                : `portwrangler: "${portArg}" is not a port or a command. Commands: list, run, clean, config. See portwrangler --help.`,
            );
            process.exitCode = 2;
            return;
          }
          process.exitCode = await portCommand(port, opts);
          return;
        }
        if (opts.kill || opts.open) {
          console.error('portwrangler: --kill and --open need a port, for example: portwrangler 3000 --kill');
          process.exitCode = 2;
          return;
        }
        // The interactive screen needs a terminal; piped, redirected or --json, print the list instead.
        if (!opts.json && process.stdout.isTTY && process.stdin.isTTY) {
          const { runTui } = await import('./tui.js');
          await runTui({ docker: opts.docker, idleHours: opts.idleHours, all: !!opts.all });
        } else {
          const { listCommand } = await import('./commands/list.js');
          await listCommand(opts);
        }
      },
    );

  program
    .command('list')
    .description('Print everything listening on a port, grouped by project')
    .option('--json', 'machine-readable output')
    .option('-a, --all', 'include desktop apps and system processes')
    .option('--no-docker', 'skip Docker containers')
    .addOption(idleOption())
    .action(async (opts: Common & { json?: boolean }) => {
      const { listCommand } = await import('./commands/list.js');
      await listCommand(opts);
    });

  program
    .command('run')
    .description(
      'Run a command and remember it for logs and restart. If its port is busy, see what uses it and choose to stop that or start on the next free port.',
    )
    .argument('<command...>', 'the command to run (put it after --)')
    .option('-p, --port <port>', 'the port the command uses, when PortWrangler cannot tell', portNumber)
    .option('-d, --detach', 'run in the background and return')
    .addOption(
      new Option(
        '--on-busy <action>',
        'when the port is in use: ask, next (free port), stop (what uses it) or fail',
      ).choices(['ask', 'next', 'stop', 'fail']),
    )
    .option('-y, --yes', 'with --on-busy stop: do not ask first (for scripts)')
    .option('--force', 'with --on-busy stop: send SIGKILL if it ignores SIGTERM for 5 seconds')
    .option('--name <name>', 'a name for its log file')
    .option('--no-docker', 'skip Docker containers when looking at the port')
    .addOption(idleOption().hideHelp())
    .addHelpText(
      'after',
      `
Examples:
  portwrangler run -- npm run dev
  portwrangler run --on-busy next -- vite
  portwrangler run -d -p 8080 -- node server.js`,
    )
    // Everything after the command belongs to the command: portwrangler run vite --port 4000
    .passThroughOptions()
    .action(async (command: string[], opts) => {
      const { runCommand } = await import('./commands/run.js');
      process.exitCode = await runCommand(command, opts);
    });

  program
    .command('clean')
    .description('Pick probably-forgotten dev servers and containers, and stop them')
    .option('-y, --yes', 'stop every forgotten service without asking (for scripts)')
    .option('--force', 'send SIGKILL to whatever ignores SIGTERM for 5 seconds')
    .option('--dry-run', 'only list what looks forgotten')
    .option('--json', 'machine-readable list of what looks forgotten')
    .option('--no-docker', 'skip Docker containers')
    .addOption(idleOption())
    .action(async (opts: Common & { yes?: boolean; force?: boolean; dryRun?: boolean; json?: boolean }) => {
      const { cleanCommand } = await import('./commands/clean.js');
      process.exitCode = await cleanCommand(opts);
    });

  program
    .command('config')
    .description('Show or change settings. The only one: update-check on|off (off unless you turn it on)')
    .argument('[setting]', 'update-check')
    .argument('[value]', 'on or off')
    .action(async (setting?: string, value?: string) => {
      const { configCommand } = await import('./commands/config.js');
      process.exitCode = await configCommand(setting, value);
    });

  return program;
}
