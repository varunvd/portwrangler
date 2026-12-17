import { describe, expect, it } from 'vitest';
import {
  isLauncher,
  isShellCommand,
  isWorkerLike,
  lineageOf,
  parseCommand,
  splitCommand,
  toolFromScript,
} from '../../src/lineage.js';
import type { ProcessInfo, Supervisor } from '../../src/types.js';

const none = () => false;
const pretty = (cmd: string, argv?: string[]) => parseCommand(cmd, argv, none).pretty;

describe('parseCommand', () => {
  it('names node tools by their package', () => {
    expect(pretty('node /home/dev/shop/node_modules/.bin/next dev')).toBe('next dev');
    expect(pretty('node /home/dev/shop/node_modules/vite/bin/vite.js --port 5173')).toBe('vite --port 5173');
    expect(pretty('/usr/bin/node /usr/lib/node_modules/npm/bin/npm-cli.js run dev')).toBe('npm run dev');
    expect(pretty('node /x/node_modules/@storybook/cli/bin/index.cjs dev -p 6006')).toBe(
      'storybook dev -p 6006',
    );
    expect(
      pretty('node --inspect -r ts-node/register /home/dev/api/node_modules/.bin/nodemon src/index.ts'),
    ).toBe('nodemon src/index.ts');
  });

  it('keeps the interpreter for plain scripts', () => {
    expect(pretty('node server.js')).toBe('node server.js');
    expect(pretty('/opt/homebrew/bin/python3.12 manage.py runserver 8000')).toBe(
      'python manage.py runserver 8000',
    );
    expect(pretty('ruby bin/rails server')).toBe('rails server');
    expect(parseCommand('python3 manage.py runserver', undefined, none).tool).toBe('manage.py');
  });

  it('handles python -m', () => {
    expect(pretty('python3 -m http.server 8000')).toBe('python -m http.server 8000');
    expect(pretty('/home/dev/api/.venv/bin/python -m uvicorn app.main:app --reload')).toBe(
      'uvicorn app.main:app --reload',
    );
    expect(pretty('/home/dev/api/.venv/bin/python3 /home/dev/api/.venv/bin/uvicorn main:app')).toBe(
      'uvicorn main:app',
    );
  });

  it('keeps deno and bun subcommands', () => {
    expect(pretty('deno task dev')).toBe('deno task dev');
    expect(pretty('bun run dev')).toBe('bun run dev');
  });

  it('shortens absolute executables and login shells', () => {
    expect(pretty('/opt/homebrew/opt/postgresql@16/bin/postgres -D /opt/homebrew/var/postgresql@16')).toBe(
      'postgres -D /opt/homebrew/var/postgresql@16',
    );
    expect(parseCommand('-zsh', undefined, none).program).toBe('zsh');
  });

  it('uses the exact argv when the OS provides it', () => {
    const p = parseCommand(
      'ignored',
      ['node', '/srv/my app/node_modules/.bin/vite', '--host', 'my host'],
      none,
    );
    expect(p.pretty).toBe('vite --host my host');
    expect(p.argv).toHaveLength(4);
  });

  it('rejoins macOS paths with spaces when they exist', () => {
    const exists = (p: string) => p === '/Users/dev/side projects/node_modules/.bin/vite';
    expect(splitCommand('node /Users/dev/side projects/node_modules/.bin/vite --port 5174', exists)).toEqual([
      'node',
      '/Users/dev/side projects/node_modules/.bin/vite',
      '--port',
      '5174',
    ]);
    expect(pretty('node /Users/dev/side projects/node_modules/.bin/vite')).toBe('vite');
  });

  it('derives tool names from script paths', () => {
    expect(toolFromScript('/a/node_modules/.bin/tsx')).toBe('tsx');
    expect(toolFromScript('/a/node_modules/next/dist/bin/next')).toBe('next');
    expect(toolFromScript('/a/node_modules/turbo/bin/turbo')).toBe('turbo');
    expect(toolFromScript('/a/node_modules/some-pkg/lib/index.js')).toBe('some-pkg');
    expect(toolFromScript('/usr/local/bin/nodemon')).toBe('nodemon');
  });

  it('recognises shells, launchers and workers', () => {
    expect(isShellCommand(parseCommand('sh -c next dev', undefined, none))).toBe(true);
    expect(isShellCommand(parseCommand('/bin/zsh -c -l source x && npm run dev', undefined, none))).toBe(
      true,
    );
    expect(isShellCommand(parseCommand('-zsh', undefined, none))).toBe(false);
    expect(isLauncher(parseCommand('npm run dev', undefined, none))).toBe(true);
    expect(isLauncher(parseCommand('node /x/node_modules/.bin/turbo run dev', undefined, none))).toBe(true);
    expect(isLauncher(parseCommand('/Applications/Code.app/Contents/MacOS/Electron', undefined, none))).toBe(
      false,
    );
    expect(isLauncher(parseCommand('node /Users/dev/.local/lib/agent/cli.js', undefined, none))).toBe(false);
    expect(isWorkerLike('next-server (v16.5.1)')).toBe(true);
    expect(
      isWorkerLike('python -c from multiprocessing.spawn import spawn_main; spawn_main(tracker_fd=5)'),
    ).toBe(true);
    expect(isWorkerLike('node server.js')).toBe(false);
  });
});

describe('lineageOf', () => {
  const p = (pid: number, ppid: number, command: string, uid = 1000): ProcessInfo => ({
    pid,
    ppid,
    uid,
    user: 'dev',
    cpuPercent: 0,
    rssBytes: 0,
    elapsedSec: 100,
    cpuTimeSec: 0,
    startedAt: `start-${pid}`,
    command,
  });
  const table = (...procs: ProcessInfo[]) => new Map(procs.map((x) => [x.pid, x]));
  const parse = (x: ProcessInfo) => parseCommand(x.command, x.argv, none);

  it('climbs from a renamed Next.js server to npm, through sh -c', () => {
    const t = table(
      p(10, 1, '-zsh'),
      p(20, 10, 'npm run dev'),
      p(30, 20, 'sh -c next dev'),
      p(40, 30, 'node /home/dev/shop/node_modules/.bin/next dev'),
      p(50, 40, 'next-server (v16.5.1)'),
    );
    const lin = lineageOf(t.get(50)!, t, new Map(), parse);
    expect(lin.chain.map((x) => x.pid)).toEqual([50, 40, 30, 20]);
    expect(lin.root.pid).toBe(20);
    expect(lin.display.pid).toBe(40);
  });

  it('stops at an AI agent or editor that ran the command, dropping its shell', () => {
    const t = table(
      p(5, 1, '/Applications/Claude.app/Contents/MacOS/Claude'),
      p(6, 5, 'claude --output-format stream-json'),
      p(7, 6, '/bin/zsh -c -l npm run dev'),
      p(8, 7, 'npm run dev'),
      p(9, 8, 'node /home/dev/shop/node_modules/.bin/vite'),
    );
    const lin = lineageOf(t.get(9)!, t, new Map(), parse);
    expect(lin.root.pid).toBe(8);
    expect(lin.chain.map((x) => x.pid)).toEqual([9, 8]);
    expect(lin.display.pid).toBe(9);
  });

  it('treats a server started directly from an interactive shell as its own root', () => {
    const t = table(p(10, 1, '-bash'), p(11, 10, 'python3 -m http.server 8000'));
    const lin = lineageOf(t.get(11)!, t, new Map(), parse);
    expect(lin.root.pid).toBe(11);
  });

  it("never climbs into another user's process", () => {
    const t = table(p(10, 1, 'npm run dev', 0), p(11, 10, 'node server.js'));
    expect(lineageOf(t.get(11)!, t, new Map(), parse).root.pid).toBe(11);
  });

  it('stops at a process supervised by launchd or systemd', () => {
    const t = table(p(10, 1, 'node /x/node_modules/.bin/nodemon app.js'), p(11, 10, 'node app.js'));
    const sup = new Map<number, Supervisor>([[11, { kind: 'systemd', label: 'app.service' }]]);
    expect(lineageOf(t.get(11)!, t, sup, parse).root.pid).toBe(11);
    expect(lineageOf(t.get(11)!, t, new Map(), parse).root.pid).toBe(10);
  });

  it('is safe against cycles in the process table', () => {
    const t = table(p(10, 11, 'npm run a'), p(11, 10, 'npm run b'));
    expect(lineageOf(t.get(10)!, t, new Map(), parse).chain.map((x) => x.pid)).toEqual([10, 11]);
  });
});
