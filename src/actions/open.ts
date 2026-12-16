import { spawn } from 'node:child_process';

/** Only localhost URLs are ever opened: PortWrangler makes no other network calls. */
export function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '::1' ||
      /^127\.\d+\.\d+\.\d+$/.test(host)
    );
  } catch {
    return false;
  }
}

function opener(url: string, platform: NodeJS.Platform): [string, string[]][] {
  switch (platform) {
    case 'darwin':
      return [['open', [url]]];
    case 'win32':
      return [['rundll32', ['url.dll,FileProtocolHandler', url]]];
    default:
      return [
        ['xdg-open', [url]],
        ['wslview', [url]],
        ['sensible-browser', [url]],
      ];
  }
}

function tryRun(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}

/** Opens a localhost URL in the default browser. */
export async function openInBrowser(
  url: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (!isLocalUrl(url)) throw new Error(`Refusing to open ${url}: PortWrangler only opens localhost URLs.`);
  for (const [cmd, args] of opener(url, platform)) {
    if (await tryRun(cmd, args)) return;
  }
  throw new Error(`Could not find a way to open a browser here. Open ${url} yourself.`);
}
