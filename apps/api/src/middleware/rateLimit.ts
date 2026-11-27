import type { NextFunction, Request, Response } from 'express';

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

export interface RateLimiterHandle {
  middleware: (req: Request, res: Response, next: NextFunction) => void;
  reset: () => void;
  configure: (overrides: Partial<RateLimiterOptions>) => void;
}

/**
 * Lightweight in-memory fixed-window IP rate limiter for public endpoints.
 * Exposes `reset()` and `configure()` hooks for deterministic unit/integration testing.
 */
export function createIpRateLimiter(initialOptions: RateLimiterOptions): RateLimiterHandle {
  let options: RateLimiterOptions = { ...initialOptions };
  const buckets = new Map<string, BucketEntry>();

  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    let entry = buckets.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, options.maxRequests - entry.count);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (entry.count > options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Too many rate comparison requests. Please try again shortly.',
      });
      return;
    }

    // Prune expired buckets opportunistically when map grows
    if (buckets.size > 1000) {
      for (const [k, v] of buckets.entries()) {
        if (v.resetAt <= now) buckets.delete(k);
      }
    }

    next();
  };

  return {
    middleware,
    reset: () => {
      buckets.clear();
    },
    configure: (overrides) => {
      options = { ...options, ...overrides };
      buckets.clear();
    },
  };
}
