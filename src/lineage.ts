import { existsSync } from 'node:fs';
import type { ProcessInfo, Supervisor } from './types.js';

const SHELLS = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ksh',
  'mksh',
  'tcsh',
  'csh',
  'ash',
  'nu',
  'pwsh',
  'xonsh',
  'elvish',
]);

const INTERPRETER = /^(node|nodejs|bun|deno|python[\d.]*|pypy3?|ruby|php|perl)$/;

/** Package managers: they start a script but never name the service themselves. */
const PACKAGE_MANAGERS = new Set([
  'npm',
  'npx',
  'pnpm',
  'pnpx',
  'yarn',
  'yarnpkg',
  'bun',
  'bunx',
  'corepack',
]);

/**
 * Programs that start dev servers as child processes. A parent is treated as
 * part of the same service only if it is one of these (or a package manager),
 * so stopping or restarting never reaches an editor, terminal or AI agent that
 * happened to launch the server.
 */
const LAUNCHERS = new Set([
  ...PACKAGE_MANAGERS,
  'deno',
  'node-dev',
  'nodemon',
  'ts-node-dev',
  'tsx',
  'ts-node',
  'turbo',
  'nx',
  'concurrently',
  'npm-run-all',
  'npm-run-all2',
  'run-p',
  'run-s',
  'wireit',
  'lerna',
  'next',
  'nuxt',
  'nuxi',
  'astro',
  'remix',
  'react-scripts',
  'vue-cli-service',
  'ng',
  'storybook',
  'start-storybook',
  'gatsby',
  'parcel',
  'webpack',
  'webpack-dev-server',
  'wrangler',
  'vercel',
  'netlify',
  'docusaurus',
  'firebase',
  'uvicorn',
  'gunicorn',
  'hypercorn',
  'flask',
  'manage.py',
  'django-admin',
  'watchfiles',
  'watchmedo',
  'streamlit',
  'uv',
  'uvx',
  'poetry',
  'pipenv',
  'hatch',
  'pdm',
  'rye',
  'cargo',
  'cargo-watch',
  'go',
  'air',
  'gow',
  'reflex',
  'watchexec',
  'entr',
  'make',
  'gmake',
  'just',
  'task',
  'mix',
  'iex',
  'elixir',
  'overmind',
  'hivemind',
  'foreman',
  'honcho',
  'dotnet',
  'bundle',
  'bundler',
  'rails',
  'rake',
  'rackup',
  'puma',
  'artisan',
  'composer',
]);

/** Tools started with `python -m` whose module name reads well on its own. */
const PY_MODULE_TOOLS = new Set([
  'uvicorn',
  'gunicorn',
  'hypercorn',
  'flask',
  'django',
  'streamlit',
  'mkdocs',
  'jupyter',
  'notebook',
  'jupyterlab',
  'sphinx_autobuild',
]);

/** Node flags that take a separate value. */
const NODE_VALUE_FLAGS = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '-C',
  '--conditions',
  '--env-file',
  '--title',
]);

const GENERIC_BIN = new Set(['index', 'cli', 'main', 'run', 'bin', 'start']);

export interface ParsedCommand {
  /** Best-effort argv (macOS ps loses quoting; paths with spaces are rejoined when they exist on disk). */
  argv: string[];
  /** Lower-case program name without extension, e.g. "node", "postgres". */
  program: string;
  /** What actually runs: the script/tool for interpreters ("next", "vite", "manage.py"), else the program. */
  tool: string;
  /** Short human-readable command, e.g. "next dev", "python manage.py runserver". */
  pretty: string;
  interpreter: boolean;
}

function base(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] ?? p;
}

function stripExt(name: string): string {
  return name.replace(/\.(c|m)?js$|\.ts$|\.py$|\.rb$|\.exe$|\.php$/i, '');
}

/**
 * Splits a command line. When `argv` is known (Linux) it is used as is. On
 * macOS ps prints arguments joined by spaces, so absolute paths that contain
 * spaces are rejoined when the joined path exists.
 */
export function splitCommand(command: string, exists: (p: string) => boolean = existsSync): string[] {
  const tokens = command.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.startsWith('/') && !exists(t)) {
      let joined = t;
      let found = -1;
      for (let j = i + 1; j < Math.min(tokens.length, i + 8); j++) {
        joined += ` ${tokens[j]}`;
        if (exists(joined)) {
          found = j;
          break;
        }
      }
      if (found > 0) {
        out.push(tokens.slice(i, found + 1).join(' '));
        i = found;
        continue;
      }
    }
    out.push(t);
  }
  return out;
}

/** Tool name for a script path: node_modules/.bin/next -> next, node_modules/npm/bin/npm-cli.js -> npm. */
export function toolFromScript(script: string): string {
  const norm = script.replace(/\\/g, '/');
  const bin = /node_modules\/\.bin\/([^/]+)$/.exec(norm);
  if (bin) return stripExt(bin[1]!).toLowerCase();
  const pkg = /node_modules\/((?:@[^/]+\/)?[^/]+)\/(.*)$/.exec(norm);
  if (pkg) {
    const full = pkg[1]!;
    const scoped = full.startsWith('@');
    const last = full.split('/').pop()!;
    const name = GENERIC_BIN.has(last) && scoped ? full.slice(1).split('/')[0]! : last;
    const binFile = /(?:^|\/)bin\/([^/]+)$/.exec(pkg[2]!);
    if (binFile) {
      const b = stripExt(binFile[1]!).toLowerCase();
      if (!GENERIC_BIN.has(b)) return b.startsWith(name) ? name : b;
    }
    return name.toLowerCase();
  }
  return base(norm);
}

/** Whether an executable is a script interpreter (node, python, ...), whatever its process now calls itself. */
export function isInterpreterPath(exe: string): boolean {
  return INTERPRETER.test(stripExt(base(exe)).toLowerCase());
}

export function parseCommand(
  command: string,
  argvKnown?: string[],
  exists: (p: string) => boolean = existsSync,
): ParsedCommand {
  const argv = argvKnown?.length ? argvKnown : splitCommand(command, exists);
  const exe = argv[0] ?? '';
  // Login shells show up as "-zsh".
  const program = stripExt(base(exe).replace(/^-/, '')).toLowerCase();
  const rest = (from: number) => argv.slice(from).join(' ');

  if (!INTERPRETER.test(program)) {
    const pretty = [base(exe).replace(/^-/, ''), rest(1)].filter(Boolean).join(' ');
    return { argv, program, tool: program, pretty, interpreter: false };
  }

  const interp = program.startsWith('python') || program.startsWith('pypy') ? 'python' : program;
  let i = 1;
  // deno/bun subcommands: "deno task dev", "bun run dev".
  if ((interp === 'deno' || interp === 'bun') && /^[a-z]+$/.test(argv[1] ?? '') && !exists(argv[1] ?? '')) {
    return { argv, program, tool: interp, pretty: [interp, rest(1)].join(' '), interpreter: true };
  }
  while (i < argv.length && argv[i]!.startsWith('-')) {
    const flag = argv[i]!;
    if (interp === 'python' && flag === '-m') {
      const mod = argv[i + 1] ?? '';
      const top = mod.split('.')[0]!.toLowerCase();
      const pretty = PY_MODULE_TOOLS.has(top)
        ? [mod, rest(i + 2)].filter(Boolean).join(' ')
        : ['python -m', mod, rest(i + 2)].filter(Boolean).join(' ');
      return { argv, program, tool: top, pretty, interpreter: true };
    }
    if (flag === '-c' || flag === '-e' || flag === '--eval' || flag === '-p' || flag === '--print') {
      return { argv, program, tool: interp, pretty: [interp, rest(i)].join(' '), interpreter: true };
    }
    if (NODE_VALUE_FLAGS.has(flag) || (interp === 'python' && (flag === '-X' || flag === '-W'))) i++;
    i++;
  }
  // macOS ps loses quoting: "/Users/me/side projects/node_modules/.bin/vite" arrives as two tokens.
  // If the script path is broken and a later token holds node_modules, take that one.
  if (argv[i]?.startsWith('/') && !exists(argv[i]!) && !/node_modules[\\/]/.test(argv[i]!)) {
    for (let j = i + 1; j < argv.length && !argv[j]!.startsWith('-'); j++) {
      if (/node_modules[\\/]/.test(argv[j]!)) {
        i = j;
        break;
      }
    }
  }
  const script = argv[i];
  if (!script) return { argv, program, tool: interp, pretty: interp, interpreter: true };
  const tool = toolFromScript(script).toLowerCase();
  // Installed tools (node_modules, or console scripts like .venv/bin/uvicorn) read better without the interpreter.
  const installed = /node_modules[\\/]/.test(script) || /(^|[\\/])bin[\\/][^\\/.]+$/.test(script);
  const pretty = installed
    ? [tool, rest(i + 1)].filter(Boolean).join(' ')
    : [interp, base(script), rest(i + 1)].filter(Boolean).join(' ');
  return { argv, program, tool, pretty, interpreter: true };
}

export function isShell(p: ParsedCommand): boolean {
  return SHELLS.has(p.program);
}

/** A non-interactive shell running a command string: "sh -c 'next dev'". */
export function isShellCommand(p: ParsedCommand): boolean {
  return isShell(p) && p.argv.slice(1).some((a) => /^-[a-z]*c[a-z]*$/i.test(a));
}

export function isPackageManager(p: ParsedCommand): boolean {
  return PACKAGE_MANAGERS.has(p.tool) || (p.tool === 'deno' && p.argv[1] === 'task');
}

export function isLauncher(p: ParsedCommand): boolean {
  return LAUNCHERS.has(p.tool) || LAUNCHERS.has(p.program);
}

/**
 * True for commands that only make sense as part of a parent: processes that
 * renamed themselves ("next-server (v16.5.1)") and worker processes.
 */
export function isWorkerLike(command: string): boolean {
  return (
    /^[\w.-]+ \(v?[\d.]+\)\s*$/.test(command) ||
    /multiprocessing[.-](spawn|fork)|from multiprocessing/.test(command) ||
    /jest-worker|worker_threads|--type=(renderer|utility|gpu)/.test(command)
  );
}

export interface Lineage {
  /** Listener first, then each parent that belongs to the same service. */
  chain: ProcessInfo[];
  /** Topmost process of the service: what restart re-runs and what stop ends. */
  root: ProcessInfo;
  /** Process whose command best names the service (e.g. "next dev" rather than "npm run dev"). */
  display: ProcessInfo;
}

/** Follows parents from a listening process up to the command that started the service. */
export function lineageOf(
  listener: ProcessInfo,
  table: Map<number, ProcessInfo>,
  supervisors: Map<number, Supervisor> = new Map(),
  parse: (p: ProcessInfo) => ParsedCommand = (p) => parseCommand(p.command, p.argv),
): Lineage {
  const chain: ProcessInfo[] = [listener];
  let tentative: ProcessInfo[] = [];
  let cur = listener;
  const seen = new Set([listener.pid]);
  while (!supervisors.has(cur.pid)) {
    const parent = table.get(cur.ppid);
    if (!parent || parent.pid <= 1 || seen.has(parent.pid) || parent.uid !== listener.uid) break;
    seen.add(parent.pid);
    const pc = parse(parent);
    if (isShellCommand(pc)) {
      tentative.push(parent);
    } else if (isLauncher(pc)) {
      chain.push(...tentative, parent);
      tentative = [];
    } else {
      break;
    }
    cur = parent;
  }
  const root = chain[chain.length - 1]!;

  // Name the service after the listener unless it is a worker or a renamed process.
  let display = listener;
  if (isWorkerLike(listener.command)) {
    for (const p of chain.slice(1)) {
      const pc = parse(p);
      if (isShell(pc) || isPackageManager(pc) || isWorkerLike(p.command)) continue;
      display = p;
      break;
    }
  }
  return { chain, root, display };
}
