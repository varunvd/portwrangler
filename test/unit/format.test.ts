import { describe, expect, it } from 'vitest';
import { containerStatus, humanBytes, sentence, tildifyCommand } from '../../src/format.js';

const MB = 1024 * 1024;

describe('humanBytes', () => {
  it('uses KB, MB and GB', () => {
    expect(humanBytes(undefined)).toBe('');
    expect(humanBytes(0)).toBe('0 KB');
    expect(humanBytes(300 * 1024)).toBe('300 KB');
    expect(humanBytes(2.5 * MB)).toBe('2.5 MB');
    expect(humanBytes(257 * MB)).toBe('257 MB');
    expect(humanBytes(1.5 * 1024 * MB)).toBe('1.5 GB');
  });

  it('picks the unit after rounding, never "1024 MB" or "1024 KB"', () => {
    expect(humanBytes(1023.6 * MB)).toBe('1.0 GB');
    expect(humanBytes(1023.4 * MB)).toBe('1023 MB');
    expect(humanBytes(1023.6 * 1024)).toBe('1.0 MB');
    expect(humanBytes(9.96 * MB)).toBe('10 MB');
  });
});

describe('sentence', () => {
  it('starts with a capital and ends with a full stop, once', () => {
    expect(sentence('running 2h, no open connections')).toBe('Running 2h, no open connections.');
    expect(sentence('Already one.')).toBe('Already one.');
    expect(sentence('')).toBe('');
  });
});

describe('tildifyCommand', () => {
  const home = '/home/dev';

  it('shortens every argument that starts in the home folder', () => {
    expect(tildifyCommand('node /home/dev/code/shop/node_modules/.bin/next dev', home)).toBe(
      'node ~/code/shop/node_modules/.bin/next dev',
    );
    expect(tildifyCommand('/home/dev/.venv/bin/python /home/dev/app.py --data=/home/dev/data', home)).toBe(
      '~/.venv/bin/python ~/app.py --data=~/data',
    );
    expect(tildifyCommand('ls /home/dev', home)).toBe('ls ~');
  });

  it('leaves other folders alone, including ones that only start with the same letters', () => {
    expect(tildifyCommand('node /home/developer/app.js', home)).toBe('node /home/developer/app.js');
    expect(tildifyCommand('node /srv/home/dev/app.js', home)).toBe('node /srv/home/dev/app.js');
    expect(tildifyCommand('node /home/dev/app.js', '/')).toBe('node /home/dev/app.js');
  });
});

describe('containerStatus', () => {
  it('shows the uptime the way it is shown for processes, with the health check', () => {
    expect(containerStatus('Up 3 hours', 3 * 3600)).toBe('up 3h');
    expect(containerStatus('Up 2 days (healthy)', 51 * 3600)).toBe('up 2d 3h (healthy)');
    expect(containerStatus('Up 5 seconds (health: starting)', 5)).toBe('up 5s (health: starting)');
  });

  it("keeps Docker's own words when the container is not simply running", () => {
    expect(containerStatus('Up 3 hours (Paused)', 3 * 3600)).toBe('Up 3 hours (Paused)');
    expect(containerStatus('Exited (0) 2 minutes ago', undefined)).toBe('Exited (0) 2 minutes ago');
    expect(containerStatus('Up 3 hours', undefined)).toBe('Up 3 hours');
  });
});
