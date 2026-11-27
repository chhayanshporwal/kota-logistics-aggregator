import IORedis from 'ioredis';
import { env } from '../config/env';

const managedClients = new Set<IORedis>();

function parseRedisConnectionOptions(redisUrl: string) {
  const parsed = new URL(redisUrl);
  const dbPath = parsed.pathname.replace(/^\//, '');
  const db = dbPath ? Number(dbPath) : 0;

  return {
    host: parsed.hostname || 'localhost',
    port: parsed.port ? Number(parsed.port) : 6379,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db: Number.isFinite(db) ? db : 0,
    tls: parsed.protocol === 'rediss:' ? {} : undefined,
  };
}

/** Connection options object safe for BullMQ Queue / Worker instantiation. */
export function getBullMqConnectionOptions() {
  return {
    ...parseRedisConnectionOptions(env.redisUrl),
    maxRetriesPerRequest: null as null,
  };
}

/** Creates a dedicated IORedis client registered for clean shutdown. */
export function createManagedRedisClient(options?: {
  maxRetriesPerRequest?: number | null;
  enableOfflineQueue?: boolean;
  lazyConnect?: boolean;
  connectTimeout?: number;
}): IORedis {
  const client = new IORedis(env.redisUrl, {
    maxRetriesPerRequest: options?.maxRetriesPerRequest ?? null,
    enableOfflineQueue: options?.enableOfflineQueue ?? true,
    lazyConnect: options?.lazyConnect ?? true,
    connectTimeout: options?.connectTimeout ?? 2000,
  });

  // Prevent unhandled error events from crashing the API when Redis is momentarily unavailable
  client.on('error', () => {});
  managedClients.add(client);
  return client;
}

let cacheClient: IORedis | null = null;

/** Fail-open Redis client for short-TTL public tracking reads. */
export function getCacheRedisClient(): IORedis {
  if (!cacheClient) {
    cacheClient = createManagedRedisClient({
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
      connectTimeout: 1000,
    });
  }
  return cacheClient;
}

/** Cleanly closes all managed Redis clients so Node/Vitest exits without hanging handles. */
export async function closeRedisConnections(): Promise<void> {
  const clients = Array.from(managedClients);
  managedClients.clear();
  cacheClient = null;

  await Promise.allSettled(
    clients.map(async (client) => {
      try {
        if (client.status !== 'end') {
          await client.quit();
        }
      } catch {
        client.disconnect();
      }
    }),
  );
}
