import { spawn } from 'node:child_process';

function pipeTo(cmd: string, args: string[], text: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
    child.stdin.on('error', () => resolve(false));
    child.stdin.end(text);
  });
}

function candidates(platform: NodeJS.Platform): [string, string[]][] {
  if (platform === 'darwin') return [['pbcopy', []]];
  if (platform === 'win32') return [['clip', []]];
  const list: [string, string[]][] = [];
  if (process.env.WAYLAND_DISPLAY) list.push(['wl-copy', []]);
  list.push(['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']], ['clip.exe', []]);
  return list;
}

/**
 * Copies text to the clipboard with the platform's tool. Falls back to the
 * OSC 52 escape sequence, which most terminals (also over SSH) understand.
 * Returns the method used.
 */
export async function copyToClipboard(
  text: string,
  write: (s: string) => void = (s) => process.stdout.write(s),
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  for (const [cmd, args] of candidates(platform)) {
    if (await pipeTo(cmd, args, text)) return cmd;
  }
  write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
  return 'terminal (OSC 52)';
}
