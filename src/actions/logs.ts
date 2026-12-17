import { spawn } from 'node:child_process';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { isContainerId } from '../safety.js';

export type LogSource =
  { kind: 'docker'; id: string; name: string } | { kind: 'file'; path: string; name: string };

export interface LogFollower {
  stop(): void;
}

const TAIL_BYTES = 64 * 1024;

/** Streams a log source: the recent part first, then new output as it arrives. */
export function followLogs(
  src: LogSource,
  onChunk: (text: string) => void,
  onEnd: (message: string) => void = () => {},
): LogFollower {
  if (src.kind === 'docker') {
    if (!isContainerId(src.id)) {
      onEnd(`"${src.id}" is not a container id.`);
      return { stop: () => {} };
    }
    const child = spawn('docker', ['logs', '--follow', '--tail', '300', src.id], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout.setEncoding('utf8').on('data', onChunk);
    child.stderr.setEncoding('utf8').on('data', onChunk);
    child.once('error', (err) => onEnd(`Could not run docker logs: ${err.message}`));
    child.once('close', (code) =>
      onEnd(code === 0 ? 'The container stopped.' : `docker logs exited with ${code}.`),
    );
    return { stop: () => child.kill() };
  }

  let pos = 0;
  let stopped = false;
  const readFrom = (start: number, end: number) => {
    const fd = openSync(src.path, 'r');
    try {
      const buf = Buffer.alloc(end - start);
      readSync(fd, buf, 0, buf.length, start);
      return buf.toString('utf8');
    } finally {
      closeSync(fd);
    }
  };
  try {
    const size = statSync(src.path).size;
    pos = Math.max(0, size - TAIL_BYTES);
    let text = readFrom(pos, size);
    if (pos > 0) text = text.slice(text.indexOf('\n') + 1); // drop a partial first line
    pos = size;
    onChunk(text);
  } catch (err) {
    onEnd(`Could not read ${src.path}: ${(err as Error).message}`);
    return { stop: () => {} };
  }
  const timer = setInterval(() => {
    if (stopped) return;
    try {
      const size = statSync(src.path).size;
      if (size < pos) pos = 0; // truncated or rotated
      if (size > pos) {
        onChunk(readFrom(pos, size));
        pos = size;
      }
    } catch {
      /* the file may be rotated; try again next tick */
    }
  }, 400);
  timer.unref?.();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/* eslint-disable no-control-regex -- terminal escape sequences are made of control characters */
/** Removes escape sequences that would break the layout, keeping colours. Handles carriage returns. */
export function cleanLogLine(line: string): string {
  const lastCr = line.lastIndexOf('\r');
  const visible = lastCr >= 0 ? line.slice(lastCr + 1) : line;
  // Keep SGR colour codes (ESC [ ... m); drop cursor movement and other controls.
  return visible
    .replace(/\x1b\[[0-9;?]*[A-Za-ln-z]/g, '')
    .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '')
    .replace(/[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f]/g, '');
}
/* eslint-enable no-control-regex */
