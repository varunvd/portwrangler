import { copyToClipboard } from '../actions/clipboard.js';
import { followLogs, type LogFollower, type LogSource } from '../actions/logs.js';
import { openInBrowser } from '../actions/open.js';
import {
  executeRestart,
  planRestart,
  type RestartPlan,
  type RestartPlanResult,
  type RestartResult,
} from '../actions/restart.js';
import {
  executeStop,
  planStop,
  type StopPlan,
  type StopPlanResult,
  type StopResult,
} from '../actions/stop.js';
import { takeSnapshot } from '../discovery/index.js';
import { ProjectDetector } from '../project.js';
import { buildOverview, type Service } from '../services.js';
import { readRegistry } from '../state.js';
import { managedIndex, type View } from './rows.js';

/** Everything the screen can do to the machine. Tests pass fakes. */
export interface Actions {
  load(): Promise<View>;
  planStop(s: Service, v: View): StopPlanResult;
  stop(plan: StopPlan, force: boolean): Promise<StopResult>;
  planRestart(s: Service, v: View): Promise<RestartPlanResult>;
  restart(plan: RestartPlan, force: boolean): Promise<RestartResult>;
  open(url: string): Promise<void>;
  /** Returns how the text was copied (e.g. "pbcopy"). */
  copy(text: string): Promise<string>;
  logSource(s: Service, v: View): LogSource | null;
  follow(src: LogSource, onChunk: (text: string) => void, onEnd: (message: string) => void): LogFollower;
}

export interface LoadOptions {
  docker: boolean;
  idleHours: number;
}

/** Takes a snapshot and builds the grouped view (also used by the plain `list`). */
export async function loadView(opts: LoadOptions): Promise<View> {
  const snapshot = await takeSnapshot({ docker: opts.docker });
  // A fresh detector each time, so a branch switch shows up on the next refresh.
  const overview = await buildOverview(snapshot, {
    idleHours: opts.idleHours,
    detector: new ProjectDetector(),
  });
  return { snapshot, overview, managed: managedIndex(overview.services, snapshot, readRegistry()) };
}

export function defaultActions(opts: LoadOptions): Actions {
  return {
    load: () => loadView(opts),
    planStop: (s, v) => planStop(s, v.snapshot, v.overview.services),
    // The force step comes after a 5 s wait the user already sat through: escalate quickly.
    stop: (plan, force) => executeStop(plan, { force, timeoutMs: force ? 500 : 5000 }),
    planRestart: async (s, v) => {
      const readEnviron =
        process.platform === 'linux' ? (await import('../discovery/linux.js')).readEnviron : undefined;
      return planRestart(s, v.snapshot, v.overview.services, readEnviron ? { readEnviron } : {});
    },
    restart: (plan, force) => executeRestart(plan, { force }),
    open: (url) => openInBrowser(url),
    copy: (text) => copyToClipboard(text),
    logSource: (s, v) => {
      if (s.kind === 'container' && s.container) {
        return { kind: 'docker', id: s.container.id, name: s.container.name };
      }
      const entry = v.managed.get(s.id);
      return entry ? { kind: 'file', path: entry.logFile, name: s.name } : null;
    },
    follow: (src, onChunk, onEnd) => followLogs(src, onChunk, onEnd),
  };
}
