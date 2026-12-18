import { describe, expect, it } from 'vitest';
import { parseLaunchctlList } from '../../src/discovery/launchctl.js';
import {
  cgroupProcsFiles,
  isOldestInCgroup,
  isSystemdMainProcess,
  parseCgroupProcs,
  parseCgroupUnit,
} from '../../src/discovery/procfs.js';

describe('launchd (macOS)', () => {
  it('maps running jobs to their labels', () => {
    const text = [
      'PID\tStatus\tLabel',
      '-\t0\tcom.apple.SafariHistoryServiceAgent',
      '791\t0\thomebrew.mxcl.postgresql@16',
      '784\t-9\thomebrew.mxcl.redis',
      '',
    ].join('\n');
    expect([...parseLaunchctlList(text)]).toEqual([
      [791, 'homebrew.mxcl.postgresql@16'],
      [784, 'homebrew.mxcl.redis'],
    ]);
  });
});

describe('systemd (Linux cgroups)', () => {
  it('finds system and user services', () => {
    expect(parseCgroupUnit('0::/system.slice/nginx.service\n')).toEqual({
      label: 'nginx.service',
      user: false,
      path: '/system.slice/nginx.service',
    });
    expect(
      parseCgroupUnit('0::/user.slice/user-1000.slice/user@1000.service/app.slice/api.service\n'),
    ).toEqual({
      label: 'api.service',
      user: true,
      path: '/user.slice/user-1000.slice/user@1000.service/app.slice/api.service',
    });
  });

  it('ignores terminal scopes, sessions and containers', () => {
    expect(
      parseCgroupUnit(
        '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.gnome.Terminal.slice/vte-spawn-1.scope\n',
      ),
    ).toBeNull();
    expect(parseCgroupUnit('0::/user.slice/user-1000.slice/session-2.scope\n')).toBeNull();
    expect(parseCgroupUnit('0::/user.slice/user-1000.slice/user@1000.service\n')).toBeNull();
    expect(parseCgroupUnit('0::/\n')).toBeNull();
  });

  it('reads cgroup v1 systemd lines', () => {
    expect(parseCgroupUnit('12:cpuset:/\n1:name=systemd:/system.slice/redis-server.service\n')).toEqual({
      label: 'redis-server.service',
      user: false,
      path: '/system.slice/redis-server.service',
    });
  });
});

describe('systemd main process', () => {
  it('only counts the process systemd itself started', () => {
    expect(isSystemdMainProcess({ ppid: 1 }, undefined)).toBe(true);
    expect(isSystemdMainProcess({ ppid: 900 }, { command: '/usr/lib/systemd/systemd --user' })).toBe(true);
    expect(isSystemdMainProcess({ ppid: 900 }, { command: '/lib/systemd/systemd --user' })).toBe(true);
    // A job started by a CI runner service, or a dev server started from a terminal in a service.
    expect(
      isSystemdMainProcess({ ppid: 900 }, { command: '/home/runner/actions-runner/bin/Runner.Worker' }),
    ).toBe(false);
    expect(isSystemdMainProcess({ ppid: 900 }, undefined)).toBe(false);
  });
});

describe('systemd main process: the oldest in its cgroup', () => {
  const started: Record<number, number> = { 700: 1000, 701: 1005, 900: 5000, 901: 5000 };
  const startOf = (pid: number) => started[pid];

  it('counts the process systemd started first', () => {
    expect(isOldestInCgroup(700, [700, 701], startOf)).toBe(true);
    // Started in the same instant as another member: still the main process.
    expect(isOldestInCgroup(900, [900, 901], startOf)).toBe(true);
  });

  it('does not count a process handed to init later, like a server a CI job left running', () => {
    expect(isOldestInCgroup(900, [700, 701, 900], startOf)).toBe(false);
  });

  it('ignores members that are already gone', () => {
    expect(isOldestInCgroup(900, [900, 12345], startOf)).toBe(true);
  });

  it('reads cgroup.procs from cgroup v2, then the v1 layouts', () => {
    expect(parseCgroupProcs('700\n701\n\n')).toEqual([700, 701]);
    expect(cgroupProcsFiles('/system.slice/runner.service')).toEqual([
      '/sys/fs/cgroup/system.slice/runner.service/cgroup.procs',
      '/sys/fs/cgroup/unified/system.slice/runner.service/cgroup.procs',
      '/sys/fs/cgroup/systemd/system.slice/runner.service/cgroup.procs',
    ]);
  });
});
