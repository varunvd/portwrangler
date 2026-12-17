import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { isRunning } from '../../src/discovery/alive.js';

describe('isRunning', () => {
  it('is true for a running process and false once it has exited', async () => {
    expect(isRunning(process.pid)).toBe(true);
    const child = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
    await new Promise((r) => child.once('exit', r));
    expect(isRunning(child.pid!)).toBe(false);
  });

  it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')(
    'treats an exited but unreaped process (a zombie) as gone',
    async () => {
      // "sleep 0" exits at once; its parent then becomes "sleep 5", which never reaps it.
      const parent = spawn('sh', ['-c', 'sleep 0 & echo $!; exec sleep 5'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const pid = await new Promise<number>((resolve) =>
        parent.stdout!.once('data', (d: Buffer) => resolve(Number(d.toString().trim()))),
      );
      await new Promise((r) => setTimeout(r, 300));
      try {
        expect(() => process.kill(pid, 0)).not.toThrow(); // still in the process table
        expect(isRunning(pid)).toBe(false);
      } finally {
        parent.kill('SIGKILL');
      }
    },
  );
});
