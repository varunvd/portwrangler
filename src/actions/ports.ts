import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, join } from 'node:path';
import { toolFromScript } from '../lineage.js';

/**
 * Guessing which port a command is about to use, so `portwrangler run` can
 * check it before starting, and start it on another port when asked.
 */

export type PortSource = 'flag' | 'env' | 'default';

/** A command and extra environment variables that start it on another port. */
export interface Retargeted {
  argv: string[];
  env: Record<string, string>;
}

export interface PortGuess {
  port: number;
  source: PortSource;
  /** The dev tool, e.g. "next" or "vite". */
  tool?: string;
  /** Where the port came from, for messages: "--port 4000", "PORT=4000", "next's default". */
  why: string;
  /** The package.json script that runs the tool, if any. */
  script?: string;
  /**
   * How to start the same command on another port, or undefined when
   * PortWrangler cannot change it (for example a port written into a
   * package.json script).
   */
  retarget?: (port: number) => Retargeted;
}

interface ToolRule {
  name: string;
  /** Matches the program and its first arguments, e.g. ["next", "dev"]. */
  match: (program: string, args: string[]) => boolean;
  port: number;
  /** Words that set the port when appended to the command. Null when only the PORT variable works. */
  flag: ((port: number) => string[]) | null;
  /** A short flag that means "port" for this tool (others may use -p for something else). */
  short?: string;
  /** Reads the PORT environment variable. */
  env?: boolean;
}

const flag = (name: string) => (p: number) => [name, String(p)];
const positional = (p: number) => [String(p)];
const sub =
  (...names: string[]) =>
  (_p: string, args: string[]) =>
    names.includes(args[0] ?? '');
const anyOrSub =
  (...names: string[]) =>
  (_p: string, args: string[]) =>
    args.length === 0 || args[0]!.startsWith('-') || names.includes(args[0]!);

/** Common dev servers and the port they use when nothing else is said. */
const TOOLS: (ToolRule & { program: string | RegExp })[] = [
  {
    program: 'next',
    name: 'next',
    match: anyOrSub('dev', 'start'),
    port: 3000,
    flag: flag('-p'),
    short: '-p',
    env: true,
  },
  { program: 'vite', name: 'vite preview', match: sub('preview'), port: 4173, flag: flag('--port') },
  { program: 'vite', name: 'vite', match: anyOrSub('dev', 'serve'), port: 5173, flag: flag('--port') },
  { program: 'astro', name: 'astro', match: anyOrSub('dev'), port: 4321, flag: flag('--port') },
  { program: /^(nuxt|nuxi)$/, name: 'nuxt', match: sub('dev'), port: 3000, flag: flag('--port'), env: true },
  { program: 'react-scripts', name: 'react-scripts', match: sub('start'), port: 3000, flag: null, env: true },
  { program: 'storybook', name: 'storybook', match: sub('dev'), port: 6006, flag: flag('-p'), short: '-p' },
  {
    program: 'start-storybook',
    name: 'storybook',
    match: () => true,
    port: 6006,
    flag: flag('-p'),
    short: '-p',
  },
  { program: 'ng', name: 'angular', match: sub('serve', 's'), port: 4200, flag: flag('--port') },
  { program: 'vue-cli-service', name: 'vue-cli', match: sub('serve'), port: 8080, flag: flag('--port') },
  { program: 'webpack', name: 'webpack', match: sub('serve'), port: 8080, flag: flag('--port') },
  { program: 'webpack-dev-server', name: 'webpack', match: () => true, port: 8080, flag: flag('--port') },
  {
    program: 'parcel',
    name: 'parcel',
    match: (_p, a) => !['build'].includes(a[0] ?? ''),
    port: 1234,
    flag: flag('--port'),
  },
  { program: 'gatsby', name: 'gatsby', match: sub('develop'), port: 8000, flag: flag('-p'), short: '-p' },
  { program: 'docusaurus', name: 'docusaurus', match: sub('start'), port: 3000, flag: flag('--port') },
  { program: 'wrangler', name: 'wrangler', match: sub('dev'), port: 8787, flag: flag('--port') },
  { program: 'remix-serve', name: 'remix', match: () => true, port: 3000, flag: null, env: true },
  {
    program: 'http-server',
    name: 'http-server',
    match: () => true,
    port: 8080,
    flag: flag('-p'),
    short: '-p',
  },
  { program: 'live-server', name: 'live-server', match: () => true, port: 8080, flag: flag('--port') },
  { program: 'serve', name: 'serve', match: () => true, port: 3000, flag: flag('--listen') },
  { program: 'expo', name: 'expo', match: sub('start'), port: 8081, flag: flag('--port') },
  {
    program: 'eleventy',
    name: 'eleventy',
    match: (_p, a) => a.includes('--serve'),
    port: 8080,
    flag: flag('--port'),
  },
  {
    program: 'hugo',
    name: 'hugo',
    match: sub('server', 'serve', 's'),
    port: 1313,
    flag: flag('--port'),
    short: '-p',
  },
  {
    program: 'jekyll',
    name: 'jekyll',
    match: sub('serve', 's'),
    port: 4000,
    flag: flag('--port'),
    short: '-P',
  },
  { program: 'rails', name: 'rails', match: sub('server', 's'), port: 3000, flag: flag('-p'), short: '-p' },
  { program: 'flask', name: 'flask', match: sub('run'), port: 5000, flag: flag('--port'), short: '-p' },
  { program: 'uvicorn', name: 'uvicorn', match: () => true, port: 8000, flag: flag('--port') },
  { program: 'fastapi', name: 'fastapi', match: sub('dev', 'run'), port: 8000, flag: flag('--port') },
  {
    program: 'mkdocs',
    name: 'mkdocs',
    match: sub('serve'),
    port: 8000,
    flag: (p) => ['-a', `127.0.0.1:${p}`],
  },
  { program: 'jupyter', name: 'jupyter', match: sub('lab', 'notebook'), port: 8888, flag: flag('--port') },
  { program: 'streamlit', name: 'streamlit', match: sub('run'), port: 8501, flag: flag('--server.port') },
  { program: 'manage.py', name: 'django', match: sub('runserver'), port: 8000, flag: positional },
  { program: 'artisan', name: 'laravel', match: sub('serve'), port: 8000, flag: flag('--port') },
  { program: 'http.server', name: 'http.server', match: () => true, port: 8000, flag: positional },
];

/** Splits a shell command line into words, honouring quotes. */
export function shellWords(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < text.length) cur += text[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (ch === '\\' && i + 1 < text.length) {
      cur += text[++i];
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (cur || has) out.push(cur);
  return out;
}

const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const WRAPPERS = new Set(['env', 'cross-env', 'npx', 'bunx', 'pnpx', 'dotenv']);
const INTERPRETERS = /^(node|nodejs|bun|deno|python\d*(\.\d+)?|ruby|php)$/;

interface Normalized {
  program: string;
  args: string[];
  /** Index in the original words where `args` start. */
  argsAt: number;
  env: Record<string, string>;
}

/** Drops env assignments, wrappers and interpreters: `PORT=1 npx next dev` -> program "next", args ["dev"]. */
export function normalize(words: string[]): Normalized {
  const env: Record<string, string> = {};
  let i = 0;
  for (;;) {
    const w = words[i];
    if (w === undefined) break;
    const m = ASSIGN.exec(w);
    if (m) {
      env[m[1]!] = m[2]!;
      i++;
      continue;
    }
    const name = basename(w).toLowerCase();
    if (WRAPPERS.has(name)) {
      i++;
      if (name === 'dotenv') while (words[i] && words[i] !== '--') i++;
      else while (words[i]?.startsWith('-') && words[i] !== '--') i++;
      if (words[i] === '--') i++;
      continue;
    }
    if (name === 'bundle' && words[i + 1] === 'exec') {
      i += 2;
      continue;
    }
    if (/^(poetry|uv|pipenv|pdm|hatch)$/.test(name) && words[i + 1] === 'run') {
      i += 2;
      continue;
    }
    break;
  }
  let program = basename(words[i] ?? '').toLowerCase();
  let at = i + 1;
  if (INTERPRETERS.test(program)) {
    // Skip interpreter flags; "python -m module" names the module.
    let j = i + 1;
    while (words[j]?.startsWith('-') && words[j] !== '-m' && !(program === 'php' && words[j] === '-S')) j++;
    if (words[j] === '-m' && words[j + 1]) {
      program = words[j + 1]!.toLowerCase();
      at = j + 2;
    } else if (program === 'php' && words[j] === '-S') {
      program = 'php -S';
      at = j + 1;
    } else if (words[j]) {
      program = toolFromScript(words[j]!).replace(/\.(c|m)?js$|\.ts$/, '');
      if (/\.py$/.test(words[j]!)) program = basename(words[j]!).toLowerCase();
      at = j + 1;
    }
  } else if (program) {
    program = toolFromScript(words[i]!);
  }
  return { program, args: words.slice(at), argsAt: at, env };
}

function validPort(v: string | undefined): number | null {
  if (!v || !/^\d{1,5}$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= 65535 ? n : null;
}

/** A port written in the arguments: --port 4000, --port=4000, -p 4000 (when -p means port), host:4000. */
function explicitPort(
  program: string,
  args: string[],
  rule: ToolRule | undefined,
): { port: number; index: number; form: 'next' | 'joined' | 'hostport' | 'bare' } | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const eq = /^(--port|--server\.port|--listen|-l)=(.+)$/.exec(a);
    if (eq) {
      const p = validPort(eq[2]!.split(':').pop());
      if (p) return { port: p, index: i, form: 'joined' };
    }
    const long = ['--port', '--server.port', '--listen', ...(rule?.short ? [rule.short] : [])];
    if (program === 'serve') long.push('-l');
    if (long.includes(a)) {
      const v = args[i + 1];
      const p = validPort(v?.includes(':') ? v.split(':').pop() : v);
      if (p) return { port: p, index: i + 1, form: v?.includes(':') ? 'hostport' : 'next' };
    }
    if (
      ((program === 'uvicorn' || program === 'gunicorn') && (a === '--bind' || a === '-b')) ||
      (program === 'mkdocs' && (a === '-a' || a === '--dev-addr'))
    ) {
      const p = validPort(args[i + 1]?.split(':').pop());
      if (p) return { port: p, index: i + 1, form: 'hostport' };
    }
  }
  // Positional forms: python -m http.server 8080, manage.py runserver [host:]8000, php -S host:8000.
  if (program === 'http.server') {
    const i = args.findIndex((a) => validPort(a) !== null);
    if (i >= 0) return { port: validPort(args[i])!, index: i, form: 'bare' };
  }
  if (program === 'manage.py' && args[0] === 'runserver' && args[1] && !args[1].startsWith('-')) {
    const p = validPort(args[1].split(':').pop());
    if (p) return { port: p, index: 1, form: args[1].includes(':') ? 'hostport' : 'bare' };
  }
  if (program === 'php -S' && args[0]) {
    const p = validPort(args[0].split(':').pop());
    if (p) return { port: p, index: 0, form: 'hostport' };
  }
  return null;
}

function replacePortWord(word: string, form: 'next' | 'joined' | 'hostport' | 'bare', port: number): string {
  if (form === 'joined') return word.replace(/=(.*?)(\d+)$/, `=$1${port}`);
  if (form === 'hostport') return word.replace(/\d+$/, String(port));
  return String(port);
}

function findRule(program: string, args: string[]): ToolRule | undefined {
  return TOOLS.find(
    (t) =>
      (typeof t.program === 'string' ? t.program === program : t.program.test(program)) &&
      t.match(program, args),
  );
}

const PM_BUILTINS = new Set([
  'install',
  'i',
  'add',
  'remove',
  'rm',
  'uninstall',
  'update',
  'up',
  'upgrade',
  'ci',
  'exec',
  'dlx',
  'x',
  'create',
  'init',
  'publish',
  'pack',
  'link',
  'unlink',
  'why',
  'outdated',
  'list',
  'ls',
  'info',
  'view',
  'config',
  'cache',
  'login',
  'logout',
  'help',
  'version',
  'audit',
  'test',
  't',
]);

/** For `npm run dev`, `pnpm dev`, `yarn start`, `bun run dev`: the script name and where its own arguments start. */
export function scriptOf(words: string[]): { pm: string; name: string; extraAt: number } | null {
  const pm = basename(words[0] ?? '')
    .toLowerCase()
    .replace(/\.(cmd|exe)$/, '');
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(pm)) return null;
  let i = 1;
  while (words[i]?.startsWith('-')) i++;
  const first = words[i];
  if (!first) return null;
  if (['run', 'run-script', 'rum', 'urn'].includes(first)) {
    let j = i + 1;
    while (words[j]?.startsWith('-')) j++;
    return words[j] ? { pm, name: words[j]!, extraAt: j + 1 } : null;
  }
  if (pm === 'npm')
    return ['start', 'restart', 'stop'].includes(first) ? { pm, name: first, extraAt: i + 1 } : null;
  if (pm === 'bun' && /\.(m?[jt]sx?|c?js)$/.test(first)) return null;
  return PM_BUILTINS.has(first) ? null : { pm, name: first, extraAt: i + 1 };
}

/** Appends arguments to a package-manager script run: npm needs "--" before them, the others do not. */
function appendScriptArgs(words: string[], pm: string, extra: string[]): string[] {
  if (pm === 'npm' && !words.includes('--')) return [...words, '--', ...extra];
  return [...words, ...extra];
}

/** Splits a script on &&, || and ; and returns its last command. */
function lastCommand(script: string): string {
  const parts = script.split(/&&|\|\||;/);
  return parts[parts.length - 1]!.trim();
}

/**
 * Guesses the port `argv` (run in `cwd`) will listen on. Returns null when it
 * cannot tell; the caller then starts the command and watches for its port.
 */
export function guessPort(
  argv: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): PortGuess | null {
  const direct = normalize(argv);
  const script = scriptOf(argv);

  // A package.json script: look inside it for the tool and any port it sets.
  if (script) {
    let body: string | undefined;
    try {
      body = (JSON.parse(readFile(join(cwd, 'package.json'))) as { scripts?: Record<string, string> })
        .scripts?.[script.name];
    } catch {
      body = undefined;
    }
    if (body === undefined) return null;
    const inner = normalize(shellWords(lastCommand(body)));
    const rule = findRule(inner.program, inner.args);
    const extraArgs = argv.slice(script.extraAt).filter((a) => a !== '--');
    // Arguments given after the script name win over the script's own.
    const given = explicitPort(inner.program, extraArgs, rule);
    if (given) {
      const at = argv.indexOf(extraArgs[given.index]!, script.extraAt);
      return {
        port: given.port,
        source: 'flag',
        why: given.form === 'next' ? `${extraArgs[given.index - 1]} ${given.port}` : extraArgs[given.index]!,
        script: script.name,
        ...(rule ? { tool: rule.name } : {}),
        retarget: (p) => ({
          argv: argv.map((w, k) => (k === at ? replacePortWord(w, given.form, p) : w)),
          env: {},
        }),
      };
    }
    const inScript = explicitPort(inner.program, inner.args, rule);
    if (inScript) {
      return {
        port: inScript.port,
        source: 'flag',
        why: `the "${script.name}" script in package.json`,
        script: script.name,
        ...(rule ? { tool: rule.name } : {}),
      };
    }
    const envPort = validPort(inner.env.PORT);
    if (envPort && (rule?.env || !rule)) {
      return {
        port: envPort,
        source: 'env',
        why: `PORT=${envPort} in the "${script.name}" script`,
        script: script.name,
        ...(rule ? { tool: rule.name } : {}),
        ...(rule?.flag
          ? { retarget: (p: number) => ({ argv: appendScriptArgs(argv, script.pm, rule.flag!(p)), env: {} }) }
          : {}),
      };
    }
    if (!rule) {
      // An unknown program: only the PORT variable gives it away.
      const shell = validPort(env.PORT);
      return shell
        ? {
            port: shell,
            source: 'env',
            why: `PORT=${shell} in your environment`,
            script: script.name,
            retarget: (p) => ({ argv, env: { PORT: String(p) } }),
          }
        : null;
    }
    return fromEnvOrDefault(rule, env, script.name, (p): Retargeted =>
      rule.flag
        ? { argv: appendScriptArgs(argv, script.pm, rule.flag(p)), env: {} }
        : { argv, env: { PORT: String(p) } },
    );
  }

  const rule = findRule(direct.program, direct.args);
  const given = explicitPort(direct.program, direct.args, rule);
  if (given) {
    const at = direct.argsAt + given.index;
    return {
      port: given.port,
      source: 'flag',
      why: given.form === 'next' ? `${argv[at - 1]} ${given.port}` : argv[at]!,
      ...(rule ? { tool: rule.name } : {}),
      retarget: (p) => ({
        argv: argv.map((w, k) => (k === at ? replacePortWord(w, given.form, p) : w)),
        env: {},
      }),
    };
  }
  const inline = validPort(direct.env.PORT);
  if (inline && (rule?.env || !rule)) {
    const k = argv.findIndex((w) => /^PORT=/.test(w));
    return {
      port: inline,
      source: 'env',
      why: `PORT=${inline}`,
      ...(rule ? { tool: rule.name } : {}),
      retarget: (p) => ({ argv: argv.map((w, i) => (i === k ? `PORT=${p}` : w)), env: {} }),
    };
  }
  if (!rule) {
    // An unknown program: only the PORT variable gives it away.
    const shell = validPort(env.PORT);
    return shell
      ? {
          port: shell,
          source: 'env',
          why: `PORT=${shell} in your environment`,
          retarget: (p) => ({ argv, env: { PORT: String(p) } }),
        }
      : null;
  }
  return fromEnvOrDefault(rule, env, undefined, (p): Retargeted =>
    rule.flag ? { argv: [...argv, ...rule.flag(p)], env: {} } : { argv, env: { PORT: String(p) } },
  );
}

function fromEnvOrDefault(
  rule: ToolRule,
  env: NodeJS.ProcessEnv,
  script: string | undefined,
  retarget: (p: number) => Retargeted,
): PortGuess {
  const shell = rule.env ? validPort(env.PORT) : null;
  const base = { tool: rule.name, ...(script ? { script } : {}) };
  if (shell) {
    return {
      ...base,
      port: shell,
      source: 'env',
      why: `PORT=${shell} in your environment`,
      retarget: (p) => ({ ...retarget(p), env: { PORT: String(p) } }),
    };
  }
  return { ...base, port: rule.port, source: 'default', why: `${rule.name}'s default`, retarget };
}

/** False when another socket already holds `port` on 127.0.0.1 or ::1. */
export async function canBind(port: number): Promise<boolean> {
  for (const host of ['127.0.0.1', '::1']) {
    const ok = await new Promise<boolean>((resolve) => {
      const srv = createServer();
      // Only "address in use" is a conflict: no IPv6, or a port below 1024 that needs root, are not.
      srv.once('error', (err: NodeJS.ErrnoException) => resolve(err.code !== 'EADDRINUSE'));
      srv.listen({ port, host, exclusive: true }, () => srv.close(() => resolve(true)));
    });
    if (!ok) return false;
  }
  return true;
}

/** The first port above `from` that nothing listens on (per `taken`) and that can be bound. */
export async function nextFreePort(
  from: number,
  taken: Set<number>,
  check: (port: number) => Promise<boolean> = canBind,
  limit = 200,
): Promise<number | null> {
  for (let p = from + 1; p <= Math.min(65535, from + limit); p++) {
    if (!taken.has(p) && (await check(p))) return p;
  }
  return null;
}
