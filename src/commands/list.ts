import { takeSnapshot } from '../discovery/index.js';
import { renderOverview } from '../render/text.js';
import { buildOverview, type Overview } from '../services.js';

export interface ListOptions {
  json?: boolean;
  all?: boolean;
  docker: boolean;
  idleHours: number;
}

/** The `list --json` document. schemaVersion changes only when a field is removed or changes meaning. */
export function listJson(overview: Overview, all: boolean): object {
  return {
    schemaVersion: 1,
    generatedAt: new Date(overview.takenAt).toISOString(),
    platform: overview.platform,
    docker: overview.docker,
    groups: overview.groups.filter((g) => all || !g.hiddenByDefault),
    warnings: overview.warnings,
  };
}

/** `portwrangler list`: the grouped list as text, or JSON for scripts. */
export async function listCommand(opts: ListOptions): Promise<void> {
  const snapshot = await takeSnapshot({ docker: opts.docker });
  const overview = await buildOverview(snapshot, { idleHours: opts.idleHours });
  process.stdout.write(
    opts.json
      ? `${JSON.stringify(listJson(overview, !!opts.all), null, 2)}\n`
      : renderOverview(overview, { all: opts.all }),
  );
}
