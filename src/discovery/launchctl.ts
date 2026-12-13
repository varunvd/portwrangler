/** Parses `launchctl list` (PID, Status, Label) into pid -> label for running jobs. */
export function parseLaunchctlList(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of text.split('\n')) {
    const m = /^(\d+)\s+\S+\s+(\S.*?)\s*$/.exec(line);
    if (m) out.set(Number(m[1]), m[2]!);
  }
  return out;
}
