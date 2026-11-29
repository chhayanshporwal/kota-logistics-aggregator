import type { NextFunction, Request, Response } from 'express';
import { getCacheRedisClient } from '../queues/redis';

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

export interface RateLimiterHandle {
  middleware: (req: Request, res: Response, next: NextFunction) => void | Promise<void>;
  configure: (nextOptions: Partial<RateLimiterOptions>) => void;
  reset: () => void;
}

function resolveClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

/**
 * Redis-backed fixed-window IP rate limiter with graceful fail-open and deterministic
 * in-memory tracking in `NODE_ENV === 'test'` (or when Redis is unavailable).
 */
export function createIpRateLimiter(initialOptions: RateLimiterOptions): RateLimiterHandle {
  let windowMs = initialOptions.windowMs;
  let maxRequests = initialOptions.maxRequests;
  let keyPrefix = initialOptions.keyPrefix ?? 'ip';
  const buckets = new Map<string, BucketEntry>();

  const applyMemoryLimit = (ip: string, res: Response, next: NextFunction) => {
    const now = Date.now();
    const existing = buckets.get(ip);

    if (!existing || now >= existing.resetAt) {
      buckets.set(ip, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    existing.count += 1;
    if (existing.count > maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Too many requests, please try again shortly.',
      });
      return;
    }

    next();
  };

  const middleware = async (req: Request, res: Response, next: NextFunction) => {
    const ip = resolveClientIp(req);

    if (process.env.NODE_ENV === 'test') {
      applyMemoryLimit(ip, res, next);
      return;
    }

    try {
      const client = getCacheRedisClient();
      if (client.status === 'wait') {
        await client.connect();
      }
      const redisKey = `rl:${keyPrefix}:${ip}`;
      const count = await client.incr(redisKey);
      if (count === 1) {
        await client.pexpire(redisKey, windowMs);
      }
      if (count > maxRequests) {
        const pttl = await client.pttl(redisKey);
        const retryAfterSec = Math.max(1, Math.ceil((pttl > 0 ? pttl : windowMs) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({
          error: 'Too many requests, please try again shortly.',
        });
        return;
      }
      next();
    } catch {
      // Fail-open when Redis is unavailable so requests never error out on cache hiccups
      next();
    }
  };

  return {
    middleware,
    configure(nextOptions) {
      if (nextOptions.windowMs !== undefined) windowMs = nextOptions.windowMs;
      if (nextOptions.maxRequests !== undefined) maxRequests = nextOptions.maxRequests;
      if (nextOptions.keyPrefix !== undefined) keyPrefix = nextOptions.keyPrefix;
      buckets.clear();
    },
    reset() {
      buckets.clear();
    },
  };
}
