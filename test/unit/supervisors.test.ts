import { describe, expect, it } from 'vitest';
import { parseLaunchctlList } from '../../src/discovery/launchctl.js';
import { parseCgroupUnit } from '../../src/discovery/procfs.js';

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
    });
    expect(
      parseCgroupUnit('0::/user.slice/user-1000.slice/user@1000.service/app.slice/api.service\n'),
    ).toEqual({
      label: 'api.service',
      user: true,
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
    });
  });
});
