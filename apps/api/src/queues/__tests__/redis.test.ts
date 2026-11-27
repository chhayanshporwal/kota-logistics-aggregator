import { afterAll, describe, expect, it } from 'vitest';
import { env } from '../../config/env';
import {
  closeBulkQueues,
  createBulkBookingWorker,
  enqueueBulkBookingJob,
  getBulkBookingQueue,
} from '../bulk.queue';
import {
  closeRedisConnections,
  createManagedRedisClient,
  getBullMqConnectionOptions,
  getCacheRedisClient,
} from '../redis';

describe('Redis & BullMQ Lifecycle Config', () => {
  afterAll(async () => {
    await closeBulkQueues();
    await closeRedisConnections();
  });

  it('defaults enableWorkers to false under Vitest and exposes seller GST defaults', () => {
    expect(env.enableWorkers).toBe(false);
    expect(env.redisUrl).toContain('6380');
    expect(env.sellerStateCode).toBe('08');
    expect(env.sellerGstin).toMatch(/^08/);
    expect(env.sellerLegalName.length).toBeGreaterThan(0);
    expect(env.sellerAddress.length).toBeGreaterThan(0);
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

  it('supports bulk-booking queue enqueue/worker lifecycle with clean shutdown', async () => {
    const suffix = `${Date.now()}`;
    const queue = getBulkBookingQueue();
    const testQueueName = `bulk-booking-test-${suffix}`;
    let processedJobId = '';

    const worker = createBulkBookingWorker({
      queueName: testQueueName,
      processor: async (data) => {
        processedJobId = data.jobId;
        return { jobId: data.jobId, status: 'COMPLETED', successCount: 1, failureCount: 0 };
      },
    });

    try {
      const { Queue } = await import('bullmq');
      const testQueue = new Queue(testQueueName, { connection: getBullMqConnectionOptions() });
      try {
        await enqueueBulkBookingJob(
          { jobId: `job-${suffix}`, userId: 'user-1' },
          { queue: testQueue },
        );
        const start = Date.now();
        while (!processedJobId && Date.now() - start < 4000) {
          await new Promise((r) => setTimeout(r, 40));
        }
        expect(processedJobId).toBe(`job-${suffix}`);
      } finally {
        await testQueue.obliterate({ force: true }).catch(() => {});
        await testQueue.close();
      }
      expect(queue.name).toBe('bulk-booking');
    } finally {
      await worker.close();
    }
  });
});
