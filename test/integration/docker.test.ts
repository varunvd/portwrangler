import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { takeSnapshot } from '../../src/discovery/index.js';
import { buildOverview } from '../../src/services.js';
import { freePort, makeProject, stopAll } from '../helpers/servers.js';

const IMAGE = 'redis:7-alpine';

function dockerReady(): boolean {
  if (process.platform === 'win32') return false;
  try {
    execFileSync('docker', ['compose', 'version'], { stdio: 'ignore', timeout: 5000 });
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
  } catch {
    return false;
  }
  // Never download images on a developer's machine; CI may pull.
  if (process.env.CI) return true;
  try {
    execFileSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

describe.runIf(dockerReady())('Docker containers', () => {
  const project = `pwtest${process.pid}`;
  let dir: string;
  let port: number;

  beforeAll(async () => {
    port = await freePort();
    dir = makeProject('pw-compose');
    writeFileSync(
      join(dir, 'docker-compose.yml'),
      `services:\n  cache:\n    image: ${IMAGE}\n    ports:\n      - "127.0.0.1:${port}:6379"\n`,
    );
    execFileSync('docker', ['compose', '-p', project, 'up', '-d', '--wait'], {
      cwd: dir,
      stdio: 'ignore',
      timeout: 120_000,
    });
  }, 150_000);

  afterAll(async () => {
    try {
      execFileSync('docker', ['compose', '-p', project, 'down', '-v', '--timeout', '1'], {
        cwd: dir,
        stdio: 'ignore',
        timeout: 60_000,
      });
    } finally {
      await stopAll([], [dir]);
    }
  }, 90_000);

  it('lists the container under the project that owns the compose file', async () => {
    const overview = await buildOverview(await takeSnapshot({ dockerTimeoutMs: 5000 }));
    const onPort = overview.services.filter((s) => s.ports.some((p) => p.port === port));
    expect(onPort).toHaveLength(1);
    const svc = onPort[0]!;
    expect(svc.kind).toBe('container');
    expect(svc.name).toBe('cache (docker: redis)');
    expect(svc.container?.composeProject).toBe(project);
    expect(svc.project?.root).toBe(dir);
    expect(overview.groups.find((g) => g.project?.root === dir)?.services).toContain(svc);
  });
});
