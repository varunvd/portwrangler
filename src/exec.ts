import { execFile } from 'node:child_process';
import { isPrivilegeEscalation } from './safety.js';

export class ToolMissingError extends Error {
  constructor(
    readonly tool: string,
    readonly hint: string,
  ) {
    super(`"${tool}" was not found on this system. ${hint}`);
    this.name = 'ToolMissingError';
  }
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface RunOptions {
  timeoutMs?: number;
  /** Exit codes that still count as success (lsof exits 1 when nothing matched). */
  okCodes?: number[];
  /** Install hint shown when the tool is missing. */
  hint?: string;
}

/**
 * Runs a program without a shell. The locale is forced to C so that output we
 * parse (dates from ps, for example) does not depend on the user's language.
 */
export function run(file: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const { timeoutMs = 5000, okCodes = [0], hint = '' } = opts;
  if (isPrivilegeEscalation([file])) return Promise.reject(new Error(`PortWrangler never runs ${file}.`));
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      },
      (err, stdout, stderr) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & { code?: string | number; killed?: boolean };
          if (e.code === 'ENOENT') return reject(new ToolMissingError(file, hint));
          if (e.killed) return reject(new Error(`${file} timed out after ${timeoutMs} ms`));
          const code = typeof e.code === 'number' ? e.code : 1;
          if (okCodes.includes(code)) return resolve({ stdout, stderr, code });
          return reject(new Error(`${file} ${args.join(' ')} failed (exit ${code}): ${stderr.trim()}`));
        }
        resolve({ stdout, stderr, code: 0 });
      },
    );
  });
}
