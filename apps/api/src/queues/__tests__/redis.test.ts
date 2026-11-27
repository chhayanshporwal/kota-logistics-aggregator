import { afterAll, describe, expect, it } from 'vitest';
import { env } from '../../config/env';
import {
  closeRedisConnections,
  createManagedRedisClient,
  getBullMqConnectionOptions,
  getCacheRedisClient,
} from '../redis';

describe('Redis & BullMQ Lifecycle Config', () => {
  afterAll(async () => {
    await closeRedisConnections();
  });

  it('defaults enableWorkers to false under Vitest unless explicitly overridden', () => {
    expect(env.enableWorkers).toBe(false);
    expect(env.redisUrl).toContain('6380');
  });

  it('parses BullMQ connection options with maxRetriesPerRequest=null', () => {
    const opts = getBullMqConnectionOptions();
    expect(opts.port).toBe(6380);
    expect(opts.maxRetriesPerRequest).toBeNull();
  });

  it('connects to mca-redis and supports cache read/write + clean shutdown', async () => {
    const client = createManagedRedisClient({ lazyConnect: true });
    await client.connect();
    expect(await client.ping()).toBe('PONG');

    const cache = getCacheRedisClient();
    await cache.connect();
    const key = `mca:test:slice1:${Date.now()}`;
    await cache.set(key, 'ok', 'EX', 5);
    expect(await cache.get(key)).toBe('ok');
    await cache.del(key);
  });
});
