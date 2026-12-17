import { emitKeypressEvents } from 'node:readline';

export interface Io {
  input: NodeJS.ReadStream;
  output: NodeJS.WriteStream;
}

const defaultIo = (): Io => ({ input: process.stdin, output: process.stdout });

/** True when PortWrangler can ask questions: both ends are a terminal. */
export function canAsk(io: Io = defaultIo()): boolean {
  return !!io.input.isTTY && !!io.output.isTTY;
}

/**
 * Waits for one key press and returns it: a lower-case character, or
 * "return", "escape" or "ctrl-c".
 */
export function readKey(io: Io = defaultIo()): Promise<string> {
  const { input } = io;
  return new Promise((resolve) => {
    emitKeypressEvents(input);
    const wasRaw = input.isRaw;
    input.setRawMode?.(true);
    input.resume();
    const onKey = (str: string | undefined, key?: { name?: string; ctrl?: boolean }) => {
      input.off('keypress', onKey);
      input.setRawMode?.(wasRaw ?? false);
      input.pause();
      if (key?.ctrl && key.name === 'c') resolve('ctrl-c');
      else if (key?.name === 'return' || key?.name === 'enter') resolve('return');
      else if (key?.name === 'escape') resolve('escape');
      else resolve((str ?? key?.name ?? '').toLowerCase());
    };
    input.on('keypress', onKey);
  });
}

/** Asks a yes/no question; only "y" means yes. */
export async function confirm(question: string, io: Io = defaultIo()): Promise<boolean> {
  io.output.write(`${question} [y/N] `);
  const key = await readKey(io);
  const yes = key === 'y';
  io.output.write(`${yes ? 'yes' : 'no'}\n`);
  return yes;
}

/**
 * Offers a few one-key choices, e.g. { s: 'stop it', n: 'start on :3001', q: 'cancel' }.
 * Returns the chosen key, or null for Escape, Ctrl+C or Enter.
 */
export async function choose(choices: Record<string, string>, io: Io = defaultIo()): Promise<string | null> {
  const keys = Object.keys(choices);
  io.output.write(`${keys.map((k) => `[${k}] ${choices[k]}`).join('   ')}  `);
  for (;;) {
    const key = await readKey(io);
    if (key === 'escape' || key === 'ctrl-c' || key === 'return') {
      io.output.write('\n');
      return null;
    }
    if (keys.includes(key)) {
      io.output.write(`→ ${choices[key]}\n`);
      return key;
    }
  }
}
