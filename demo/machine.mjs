#!/usr/bin/env node
/**
 * The staged "messy machine" for the demo recordings (see demo/README.md).
 *
 *   node demo/machine.mjs start [--root DIR] [--port-offset N] [--no-docker]
 *   node demo/machine.mjs stop  [--root DIR]
 *
 * start creates project folders under DIR/code, starts their stand-in dev servers
 * (and, with Docker, two containers), and keeps some of them busy with open
 * connections, the way a browser tab would. stop ends only what start began.
 * Record on a machine with nothing else running (the Demo workflow uses a fresh
 * GitHub runner): PortWrangler shows everything that listens on a port.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';

/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const nodeBin = () => `#!/usr/bin/env node\nrequire(${JSON.stringify(join(HERE, 'stand-in.cjs'))});\n`;
const pythonBin = () =>
  `#!/usr/bin/env python3\nimport runpy\nrunpy.run_path(${JSON.stringify(join(HERE, 'stand-in.py'))}, run_name="__main__")\n`;

/**
 * @typedef {{ files: Record<string, string>, branch: string }} Project
 * @typedef {{ name: string, project: string, command: string, args: string[], port: number, rss: number, busy?: boolean, title?: string }} Server
 */

/** @param {string} root @param {number} o the port offset */
function design(root, o) {
  /** @type {Record<string, Project>} */
  const projects = {
    'shop-frontend': {
      branch: 'main',
      files: {
        'package.json': json({
          name: 'shop-frontend',
          private: true,
          scripts: { dev: 'next dev', storybook: `storybook dev -p ${6006 + o}` },
        }),
        'node_modules/.bin/next': nodeBin(),
        'node_modules/.bin/storybook': nodeBin(),
      },
    },
    'shop-api': {
      branch: 'feature/checkout',
      files: {
        'pyproject.toml': '[project]\nname = "shop-api"\nversion = "0.4.0"\nrequires-python = ">=3.12"\n',
        '.venv/bin/uvicorn': pythonBin(),
        'compose.yaml': [
          '# Local services for shop-api.',
          'services:',
          '  redis:',
          '    image: redis:7-alpine',
          `    ports: ['${HOST}:${6379 + o}:6379']`,
          '  mail:',
          '    image: axllent/mailpit:latest',
          `    ports: ['${HOST}:${8025 + o}:8025', '${HOST}:${1025 + o}:1025']`,
          '',
        ].join('\n'),
      },
    },
    'admin-dashboard': {
      branch: 'redesign',
      files: {
        'package.json': json({ name: 'admin-dashboard', private: true, scripts: { dev: 'vite' } }),
        'node_modules/.bin/vite': nodeBin(),
      },
    },
    blog: {
      branch: 'drafts',
      files: { 'hugo.toml': 'title = "Notes"\n' },
    },
    'realtime-prototype': {
      branch: 'spike/websockets',
      files: {
        'package.json': json({ name: 'realtime-prototype', private: true }),
        'server.js': `require(${JSON.stringify(join(HERE, 'stand-in.cjs'))});\n`,
      },
    },
    // Nothing runs here yet: the "port in use" scenario starts `npm run dev` in it.
    'checkout-app': {
      branch: 'main',
      files: {
        'package.json': json({
          name: 'checkout-app',
          version: '0.1.0',
          private: true,
          scripts: { dev: 'next dev' },
        }),
        'node_modules/.bin/next': nodeBin(),
      },
    },
  };
  const hugo = join(root, 'bin', 'hugo');
  /** @type {Server[]} */
  const servers = [
    {
      name: 'next dev',
      project: 'shop-frontend',
      command: 'npm',
      args: ['run', 'dev'],
      port: 3000 + o,
      rss: 620,
      busy: true,
    },
    {
      name: 'storybook',
      project: 'shop-frontend',
      command: 'npm',
      args: ['run', 'storybook'],
      port: 6006 + o,
      rss: 430,
    },
    {
      name: 'uvicorn',
      project: 'shop-api',
      command: join(root, 'code', 'shop-api', '.venv', 'bin', 'uvicorn'),
      args: ['app.main:app', '--reload', '--port', String(8000 + o)],
      port: 8000 + o,
      rss: 90,
      busy: true,
    },
    {
      name: 'vite',
      project: 'admin-dashboard',
      command: 'npm',
      args: ['run', 'dev'],
      port: 5173 + o,
      rss: 210,
    },
    {
      name: 'hugo',
      project: 'blog',
      command: hugo,
      args: ['server', '-D', '--port', String(1313 + o)],
      // hugo is a Go binary: show its command line rather than the Node.js stand-in's.
      title: `hugo server -D --port ${1313 + o}`,
      port: 1313 + o,
      rss: 60,
      busy: true,
    },
    {
      name: 'prototype',
      project: 'realtime-prototype',
      command: 'node',
      args: ['server.js'],
      port: 8080 + o,
      rss: 120,
    },
  ];
  const containerPorts = [6379 + o, 8025 + o, 1025 + o];
  // The app talks to redis; the mail catcher sits unused.
  const busyContainerPorts = [6379 + o];
  return { projects, servers, hugo, containerPorts, busyContainerPorts };
}

/** @param {number} port */
function canListen(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, HOST, () => server.close(() => resolve(true)));
  });
}

/** @param {number} port */
function accepts(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, HOST);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {number} port @param {number} ms */
async function waitFor(port, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await accepts(port)) return true;
    await sleep(200);
  }
  return false;
}

/** The start time ps reports, used to make sure stop only signals what start began. @param {number} pid */
function startedAt(pid) {
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function dockerWorks() {
  try {
    execFileSync('docker', ['info', '--format', '{{.ServerVersion}}'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/** @param {string} root @param {string} name @param {string} command @param {string[]} args @param {{ cwd: string, env: NodeJS.ProcessEnv }} opts */
function launch(root, name, command, args, opts) {
  const log = openSync(join(root, 'logs', `${name}.log`), 'a');
  const child = spawn(command, args, { ...opts, detached: true, stdio: ['ignore', log, log] });
  closeSync(log);
  child.unref();
  if (!child.pid) throw new Error(`Could not start ${name}.`);
  return { name, pid: child.pid };
}

/** @param {{ root: string, offset: number, docker: boolean }} opts */
async function start({ root, offset, docker }) {
  const stateFile = join(root, 'machine.json');
  if (existsSync(stateFile)) throw new Error(`${root} already has a demo machine. Run "stop" first.`);
  const { projects, servers, hugo, containerPorts, busyContainerPorts } = design(root, offset);
  const useDocker = docker && dockerWorks();
  const ports = [...servers.map((s) => s.port), ...(useDocker ? containerPorts : [])];
  const taken = [];
  for (const port of ports) if (!(await canListen(port))) taken.push(port);
  if (taken.length) {
    throw new Error(`Port ${taken.join(', ')} is already in use. Nothing was started. Try --port-offset.`);
  }

  for (const [name, project] of Object.entries(projects)) {
    const dir = join(root, 'code', name);
    for (const [rel, content] of Object.entries({
      ...project.files,
      '.git/HEAD': `ref: refs/heads/${project.branch}\n`,
    })) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
      if (/(^|\/)\.?bin\//.test(rel)) chmodSync(join(dir, rel), 0o755);
    }
  }
  mkdirSync(dirname(hugo), { recursive: true });
  writeFileSync(hugo, nodeBin());
  chmodSync(hugo, 0o755);
  mkdirSync(join(root, 'logs'), { recursive: true });

  const busy = [
    ...servers.filter((s) => s.busy).map((s) => s.port),
    ...(useDocker ? busyContainerPorts : []),
  ];
  /** @type {{ name: string, pid: number, startedAt: string }[]} */
  const started = [];
  const record = () =>
    writeFileSync(stateFile, json({ root, offset, docker: useDocker, processes: started }));
  try {
    await launchAll();
  } catch (err) {
    // Leave nothing half-started behind.
    stop({ root });
    throw err;
  }

  async function launchAll() {
    for (const s of servers) {
      const env = {
        ...process.env,
        PORT: String(s.port),
        DEMO_RSS_MB: String(s.rss),
        DEMO_HOST: HOST,
        BROWSER: 'none',
        npm_config_update_notifier: 'false',
        ...(s.title ? { DEMO_PROCESS_TITLE: s.title } : {}),
      };
      const p = launch(root, s.name, s.command, s.args, { cwd: join(root, 'code', s.project), env });
      started.push({ ...p, startedAt: startedAt(p.pid) });
      record();
    }
    for (const s of servers) {
      if (!(await waitFor(s.port, 30_000)))
        throw new Error(`${s.name} did not start on :${s.port}. See ${root}/logs.`);
    }
    if (useDocker) {
      execFileSync('docker', ['compose', 'up', '--detach', '--wait', '--quiet-pull'], {
        cwd: join(root, 'code', 'shop-api'),
        stdio: 'inherit',
      });
    }
    const visitor = launch(root, 'visitor', process.execPath, [join(HERE, 'visitor.cjs')], {
      cwd: root,
      env: { ...process.env, DEMO_HOST: HOST, DEMO_VISIT: busy.join(',') },
    });
    started.push({ ...visitor, startedAt: startedAt(visitor.pid) });
    record();
  }
  console.log(
    `Demo machine ready in ${root}: ${servers.length} servers${useDocker ? ', 2 containers' : ''}.`,
  );
  console.log(`Busy (open connections): ${busy.map((p) => `:${p}`).join(' ')}`);
}

/** @param {{ root: string }} opts */
function stop({ root }) {
  const stateFile = join(root, 'machine.json');
  if (!existsSync(stateFile)) {
    console.log(`No demo machine in ${root}.`);
    return;
  }
  /** @type {{ docker: boolean, processes: { name: string, pid: number, startedAt: string }[] }} */
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  for (const p of state.processes) {
    // Only what start began: same pid and the same start time.
    if (!p.startedAt || startedAt(p.pid) !== p.startedAt) continue;
    try {
      // Each one leads its own process group (npm, its shell and the server).
      process.kill(-p.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
  if (state.docker) {
    execFileSync('docker', ['compose', 'down', '--timeout', '2'], {
      cwd: join(root, 'code', 'shop-api'),
      stdio: 'inherit',
    });
  }
  renameSync(stateFile, join(root, 'machine.stopped.json'));
  console.log(`Demo machine in ${root} stopped.`);
}

/** @param {string[]} argv */
function parse(argv) {
  const [command, ...rest] = argv;
  const value = (/** @type {string} */ flag) => {
    const i = rest.indexOf(flag);
    return i === -1 ? undefined : rest[i + 1];
  };
  const root =
    value('--root') ?? process.env.PW_DEMO_ROOT ?? join(process.env.RUNNER_TEMP ?? tmpdir(), 'pw-demo');
  return {
    command,
    root,
    offset: Number(value('--port-offset') ?? 0),
    docker: !rest.includes('--no-docker'),
  };
}

const opts = parse(process.argv.slice(2));
try {
  if (opts.command === 'start') await start(opts);
  else if (opts.command === 'stop') stop(opts);
  else
    throw new Error('Usage: node demo/machine.mjs start|stop [--root DIR] [--port-offset N] [--no-docker]');
} catch (err) {
  console.error(`demo machine: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
