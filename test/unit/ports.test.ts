import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  canBind,
  guessPort,
  nextFreePort,
  normalize,
  scriptOf,
  shellWords,
} from '../../src/actions/ports.js';

const noEnv = {};
const pkg = (scripts: Record<string, string>) => () => JSON.stringify({ name: 'app', scripts });
const guess = (argv: string[], env: NodeJS.ProcessEnv = noEnv, read = pkg({})) =>
  guessPort(argv, '/app', env, read);

describe('shellWords', () => {
  it('splits like a shell, honouring quotes and escapes', () => {
    expect(shellWords(`next dev -p 4000`)).toEqual(['next', 'dev', '-p', '4000']);
    expect(shellWords(`node "my server.js" --name 'a b' c\\ d ""`)).toEqual([
      'node',
      'my server.js',
      '--name',
      'a b',
      'c d',
      '',
    ]);
  });
});

describe('normalize', () => {
  it('drops env assignments, wrappers and interpreters', () => {
    expect(normalize(['PORT=4000', 'npx', '--yes', 'next', 'dev'])).toMatchObject({
      program: 'next',
      args: ['dev'],
      env: { PORT: '4000' },
    });
    expect(normalize(['cross-env', 'NODE_ENV=dev', 'vite'])).toMatchObject({ program: 'vite', args: [] });
    expect(normalize(['node', '--inspect', './node_modules/.bin/next', 'dev'])).toMatchObject({
      program: 'next',
      args: ['dev'],
    });
    expect(normalize(['python3', '-m', 'uvicorn', 'app:app'])).toMatchObject({
      program: 'uvicorn',
      args: ['app:app'],
    });
    expect(normalize(['python', 'manage.py', 'runserver'])).toMatchObject({
      program: 'manage.py',
      args: ['runserver'],
    });
    expect(normalize(['bundle', 'exec', 'rails', 's'])).toMatchObject({ program: 'rails', args: ['s'] });
    expect(normalize(['poetry', 'run', 'flask', 'run'])).toMatchObject({ program: 'flask', args: ['run'] });
  });
});

describe('scriptOf', () => {
  it('finds the package.json script a package manager runs', () => {
    expect(scriptOf(['npm', 'run', 'dev'])).toEqual({ pm: 'npm', name: 'dev', extraAt: 3 });
    expect(scriptOf(['npm', 'start'])).toEqual({ pm: 'npm', name: 'start', extraAt: 2 });
    expect(scriptOf(['pnpm', 'dev'])).toEqual({ pm: 'pnpm', name: 'dev', extraAt: 2 });
    expect(scriptOf(['yarn', 'run', 'serve'])).toEqual({ pm: 'yarn', name: 'serve', extraAt: 3 });
    expect(scriptOf(['bun', 'run', 'dev'])).toEqual({ pm: 'bun', name: 'dev', extraAt: 3 });
    expect(scriptOf(['npm', 'install'])).toBeNull();
    expect(scriptOf(['pnpm', 'add', 'vite'])).toBeNull();
    expect(scriptOf(['bun', 'server.ts'])).toBeNull();
    expect(scriptOf(['next', 'dev'])).toBeNull();
  });
});

describe('guessPort for a direct command', () => {
  it('uses the tool default and moves it with the tool flag', () => {
    const g = guess(['next', 'dev'])!;
    expect(g).toMatchObject({ port: 3000, source: 'default', tool: 'next', why: "next's default" });
    expect(g.retarget!(3001)).toEqual({ argv: ['next', 'dev', '-p', '3001'], env: {} });
    expect(guess(['npx', '--yes', 'vite'])!.retarget!(5174).argv).toEqual([
      'npx',
      '--yes',
      'vite',
      '--port',
      '5174',
    ]);
    expect(guess(['astro', 'dev'])!.port).toBe(4321);
    expect(guess(['vite', 'preview'])!.port).toBe(4173);
    expect(guess(['storybook', 'dev'])!.port).toBe(6006);
    expect(guess(['bundle', 'exec', 'rails', 's'])!.retarget!(3001).argv).toEqual([
      'bundle',
      'exec',
      'rails',
      's',
      '-p',
      '3001',
    ]);
    expect(guess(['uvicorn', 'app:app', '--reload'])!.retarget!(8001).argv).toEqual([
      'uvicorn',
      'app:app',
      '--reload',
      '--port',
      '8001',
    ]);
  });

  it('reads an explicit port and replaces it in place', () => {
    const a = guess(['vite', '--port', '4000'])!;
    expect(a).toMatchObject({ port: 4000, source: 'flag', why: '--port 4000' });
    expect(a.retarget!(4001).argv).toEqual(['vite', '--port', '4001']);
    expect(guess(['vite', '--port=4000'])!.retarget!(4001).argv).toEqual(['vite', '--port=4001']);
    expect(guess(['next', 'dev', '-p', '3005'])!.port).toBe(3005);
    expect(guess(['python3', '-m', 'http.server', '9000'])!.retarget!(9001).argv).toEqual([
      'python3',
      '-m',
      'http.server',
      '9001',
    ]);
    expect(guess(['python', 'manage.py', 'runserver', '0.0.0.0:8000'])!.retarget!(8001).argv).toEqual([
      'python',
      'manage.py',
      'runserver',
      '0.0.0.0:8001',
    ]);
    expect(guess(['php', '-S', 'localhost:8000'])!.retarget!(8001).argv).toEqual([
      'php',
      '-S',
      'localhost:8001',
    ]);
    expect(guess(['gunicorn', '-b', '127.0.0.1:9000', 'app:app'])!.port).toBe(9000);
  });

  it('does not treat -p as a port for tools where it means something else', () => {
    expect(guess(['tsc', '-p', 'tsconfig.json'])).toBeNull();
    expect(guess(['vite', '-p', '4000'])!.port).toBe(5173);
  });

  it('uses positional ports for http.server and Django when moving them', () => {
    expect(guess(['python', '-m', 'http.server'])!.retarget!(8001).argv).toEqual([
      'python',
      '-m',
      'http.server',
      '8001',
    ]);
    expect(guess(['python', 'manage.py', 'runserver'])!.retarget!(8001).argv).toEqual([
      'python',
      'manage.py',
      'runserver',
      '8001',
    ]);
  });

  it('uses PORT for tools that read it', () => {
    const g = guess(['react-scripts', 'start'])!;
    expect(g.port).toBe(3000);
    expect(g.retarget!(3001)).toEqual({ argv: ['react-scripts', 'start'], env: { PORT: '3001' } });
    const shell = guess(['next', 'dev'], { PORT: '4100' })!;
    expect(shell).toMatchObject({ port: 4100, source: 'env', why: 'PORT=4100 in your environment' });
    expect(shell.retarget!(4101)).toEqual({ argv: ['next', 'dev', '-p', '4101'], env: { PORT: '4101' } });
    // Vite ignores PORT.
    expect(guess(['vite'], { PORT: '4100' })!.port).toBe(5173);
    expect(guess(['node', 'server.js'], { PORT: '8080' })).toMatchObject({ port: 8080, source: 'env' });
    expect(guess(['PORT=7000', 'node', 'server.js'])!.retarget!(7001).argv).toEqual([
      'PORT=7001',
      'node',
      'server.js',
    ]);
  });

  it('gives up on unknown programs without a PORT', () => {
    expect(guess(['node', 'server.js'])).toBeNull();
    expect(guess(['vite', 'build'])).toBeNull();
    expect(guess(['tsx', 'watch', 'src/index.ts'])).toBeNull();
    expect(guess([])).toBeNull();
  });
});

describe('guessPort for package.json scripts', () => {
  it('looks inside the script and passes the new port after it', () => {
    const read = pkg({ dev: 'prisma generate && next dev', start: 'vite' });
    const g = guess(['npm', 'run', 'dev'], noEnv, read)!;
    expect(g).toMatchObject({ port: 3000, tool: 'next', script: 'dev', source: 'default' });
    expect(g.retarget!(3001).argv).toEqual(['npm', 'run', 'dev', '--', '-p', '3001']);
    expect(guess(['pnpm', 'dev'], noEnv, read)!.retarget!(3001).argv).toEqual(['pnpm', 'dev', '-p', '3001']);
    expect(guess(['yarn', 'start'], noEnv, read)!.retarget!(5174).argv).toEqual([
      'yarn',
      'start',
      '--port',
      '5174',
    ]);
  });

  it('reports a port written into the script, which it cannot change', () => {
    const g = guess(['npm', 'run', 'dev'], noEnv, pkg({ dev: 'vite --port 4000' }))!;
    expect(g).toMatchObject({ port: 4000, source: 'flag', why: 'the "dev" script in package.json' });
    expect(g.retarget).toBeUndefined();
  });

  it('honours PORT set in the script', () => {
    const plain = guess(['npm', 'start'], noEnv, pkg({ start: 'PORT=4000 node server.js' }))!;
    expect(plain).toMatchObject({ port: 4000, source: 'env', why: 'PORT=4000 in the "start" script' });
    expect(plain.retarget).toBeUndefined();
    const next = guess(['npm', 'run', 'dev'], noEnv, pkg({ dev: 'cross-env PORT=4000 next dev' }))!;
    expect(next.port).toBe(4000);
    expect(next.retarget!(4001).argv).toEqual(['npm', 'run', 'dev', '--', '-p', '4001']);
  });

  it('prefers a port given after the script name', () => {
    const g = guess(['npm', 'run', 'dev', '--', '--port', '4100'], noEnv, pkg({ dev: 'vite' }))!;
    expect(g).toMatchObject({ port: 4100, source: 'flag', why: '--port 4100' });
    expect(g.retarget!(4101).argv).toEqual(['npm', 'run', 'dev', '--', '--port', '4101']);
  });

  it('returns null without a package.json or the script', () => {
    const missing = () => {
      throw new Error('ENOENT');
    };
    expect(guess(['npm', 'run', 'dev'], noEnv, missing)).toBeNull();
    expect(guess(['npm', 'run', 'nope'], noEnv, pkg({ dev: 'vite' }))).toBeNull();
    expect(guess(['npm', 'run', 'build'], noEnv, pkg({ build: 'tsc -p .' }))).toBeNull();
  });
});

describe('free ports', () => {
  it('skips taken ports and ports that cannot be bound', async () => {
    const check = async (p: number) => p !== 3002;
    expect(await nextFreePort(3000, new Set([3001]), check)).toBe(3003);
    expect(await nextFreePort(65534, new Set([65535]), check)).toBeNull();
  });

  it('cannot bind a port another process listens on', async () => {
    const srv = createServer();
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    expect(await canBind(port)).toBe(false);
    await new Promise((r) => srv.close(r));
    expect(await canBind(port)).toBe(true);
  });
});
