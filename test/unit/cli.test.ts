import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/commands/port.js', async (orig) => ({
  ...(await orig<typeof import('../../src/commands/port.js')>()),
  portCommand: vi.fn(async () => 0),
}));
vi.mock('../../src/commands/run.js', () => ({ runCommand: vi.fn(async () => 0) }));
vi.mock('../../src/commands/clean.js', () => ({ cleanCommand: vi.fn(async () => 0) }));
vi.mock('../../src/commands/list.js', () => ({ listCommand: vi.fn(async () => {}) }));
vi.mock('../../src/commands/config.js', () => ({ configCommand: vi.fn(async () => 0) }));
vi.mock('../../src/tui.js', () => ({ runTui: vi.fn(async () => {}) }));

const { createProgram } = await import('../../src/program.js');
const { portCommand } = await import('../../src/commands/port.js');
const { runCommand } = await import('../../src/commands/run.js');
const { cleanCommand } = await import('../../src/commands/clean.js');
const { listCommand } = await import('../../src/commands/list.js');
const { configCommand } = await import('../../src/commands/config.js');
const { runTui } = await import('../../src/tui.js');

async function cli(...args: string[]) {
  const errors: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((m: string) => void errors.push(m));
  const program = createProgram()
    .exitOverride()
    .configureOutput({ writeErr: (s) => void errors.push(s), writeOut: () => {} });
  for (const c of program.commands)
    c.exitOverride().configureOutput({ writeErr: (s) => void errors.push(s) });
  await program.parseAsync(['node', 'portwrangler', ...args]);
  return { errors, exitCode: process.exitCode };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('the command line', () => {
  it('without a terminal, prints the list instead of opening the screen', async () => {
    await cli();
    expect(runTui).not.toHaveBeenCalled();
    expect(listCommand).toHaveBeenCalledWith(expect.objectContaining({ docker: true, idleHours: 4 }));
    await cli('--json', '--no-docker', '--idle-hours', '2');
    expect(listCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ json: true, docker: false, idleHours: 2 }),
    );
  });

  it('portwrangler <port> passes --kill, --yes and --force through, and never kills by default', async () => {
    await cli('3000');
    expect(portCommand).toHaveBeenLastCalledWith(3000, expect.not.objectContaining({ kill: true }));
    await cli(':8080', '--kill', '--yes', '--force');
    expect(portCommand).toHaveBeenLastCalledWith(
      8080,
      expect.objectContaining({ kill: true, yes: true, force: true }),
    );
  });

  it('explains bad ports and unknown commands with exit code 2', async () => {
    let r = await cli('99999');
    expect(r.exitCode).toBe(2);
    expect(r.errors.join('')).toContain('99999 is not a valid port');
    r = await cli('lsit');
    expect(r.exitCode).toBe(2);
    expect(r.errors.join('')).toContain('"lsit" is not a port or a command');
    r = await cli('--kill');
    expect(r.exitCode).toBe(2);
    expect(r.errors.join('')).toContain('need a port');
    expect(portCommand).not.toHaveBeenCalled();
  });

  it('run keeps everything after the command for the command itself', async () => {
    await cli('run', '--on-busy', 'next', '--', 'npm', 'run', 'dev', '--port', '4000', '-y');
    expect(runCommand).toHaveBeenLastCalledWith(
      ['npm', 'run', 'dev', '--port', '4000', '-y'],
      expect.objectContaining({ onBusy: 'next' }),
    );
    const opts = vi.mocked(runCommand).mock.calls.at(-1)![1];
    expect(opts.yes).toBeUndefined(); // -y after the command is the command's, not --yes
    await cli('run', '-d', '-p', '8080', 'node', 'server.js', '--inspect');
    expect(runCommand).toHaveBeenLastCalledWith(
      ['node', 'server.js', '--inspect'],
      expect.objectContaining({ detach: true, port: 8080 }),
    );
  });

  it('run rejects an unknown --on-busy action and a bad --port', async () => {
    await expect(cli('run', '--on-busy', 'kill', '--', 'vite')).rejects.toThrow();
    await expect(cli('run', '-p', '0', '--', 'vite')).rejects.toThrow();
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('clean only stops without asking when given --yes', async () => {
    await cli('clean');
    expect(cleanCommand).toHaveBeenLastCalledWith(expect.not.objectContaining({ yes: true }));
    await cli('clean', '--yes', '--force', '--dry-run');
    expect(cleanCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ yes: true, force: true, dryRun: true }),
    );
  });

  it('config shows and changes settings', async () => {
    await cli('config');
    expect(configCommand).toHaveBeenLastCalledWith(undefined, undefined);
    await cli('config', 'update-check', 'on');
    expect(configCommand).toHaveBeenLastCalledWith('update-check', 'on');
  });

  it('rejects a bad --idle-hours', async () => {
    await expect(cli('--idle-hours', '0')).rejects.toThrow();
    await expect(cli('list', '--idle-hours', 'soon')).rejects.toThrow();
  });
});
