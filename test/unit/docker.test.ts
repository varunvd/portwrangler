import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  parseDockerLabels,
  parseDockerPorts,
  parseDockerPs,
  parseDockerUptime,
} from '../../src/discovery/docker.js';

const fx = (p: string) => readFileSync(fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url)), 'utf8');

describe('docker ps parsing', () => {
  const containers = parseDockerPs(fx('docker/ps.jsonl'));

  it('reads every JSON line and skips noise', () => {
    expect(containers.map((c) => c.name)).toEqual(['shop-db-1', 'shop-cache-1', 'quirky_hopper', 'worker']);
  });

  it('extracts compose project, service and working directory', () => {
    expect(containers[0]).toMatchObject({
      image: 'postgres:16-alpine',
      composeProject: 'shop',
      composeService: 'db',
      composeWorkingDir: '/home/dev/code/shop',
      uptimeSec: 3 * 3600,
    });
    expect(containers[0]!.ports).toEqual([
      { hostAddress: '0.0.0.0', hostPort: 5432, containerPort: 5432, protocol: 'tcp' },
      { hostAddress: '::', hostPort: 5432, containerPort: 5432, protocol: 'tcp' },
    ]);
  });

  it('keeps label values that contain commas', () => {
    expect(containers[0]!.labels['com.docker.compose.project.config_files']).toBe(
      '/home/dev/code/shop/docker-compose.yml,/home/dev/code/shop/docker-compose.override.yml',
    );
    expect(parseDockerLabels('a=1,b=x,y,c=')).toEqual({ a: '1', b: 'x,y', c: '' });
    expect(parseDockerLabels('')).toEqual({});
  });

  it('expands port ranges and ignores unpublished ports', () => {
    const nginx = containers[2]!;
    expect(nginx.ports.map((p) => `${p.hostAddress}:${p.hostPort}->${p.containerPort}`)).toEqual([
      '0.0.0.0:8000->80',
      '0.0.0.0:8001->81',
      '0.0.0.0:8002->82',
      ':::8000->80',
      ':::8001->81',
      ':::8002->82',
    ]);
    expect(containers[3]!.ports).toEqual([]);
    expect(parseDockerPorts('5353/udp, 0.0.0.0:53->53/udp')).toEqual([
      { hostAddress: '0.0.0.0', hostPort: 53, containerPort: 53, protocol: 'udp' },
    ]);
  });

  it('parses uptime text', () => {
    expect(parseDockerUptime('Up Less than a second')).toBe(0);
    expect(parseDockerUptime('Up About a minute')).toBe(60);
    expect(parseDockerUptime('Up About an hour')).toBe(3600);
    expect(parseDockerUptime('Up 5 minutes')).toBe(300);
    expect(parseDockerUptime('Up 2 days (unhealthy)')).toBe(2 * 86400);
    expect(parseDockerUptime('Up 1 week')).toBe(604800);
    expect(parseDockerUptime('Exited (0) 3 hours ago')).toBeUndefined();
    expect(parseDockerUptime('Up 3 hours (Paused)')).toBe(3 * 3600);
  });
});
