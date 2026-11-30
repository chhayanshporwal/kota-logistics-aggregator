import { createHash } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../db/prisma';
import { getCacheRedisClient } from '../queues/redis';

export interface PartnerVendorContext {
  userId: string;
  apiKeyId: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    partnerVendor?: PartnerVendorContext;
  }
}

const PARTNER_RATE_LIMIT_MAX = 120;
const PARTNER_RATE_LIMIT_WINDOW_MS = 60_000;

export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey.trim()).digest('hex');
}

/**
 * Authenticates `X-API-Key` header via SHA-256 lookup against `vendor_api_keys`,
 * verifies active APPROVED VENDOR account, updates `lastUsedAt`, and applies
 * Redis-backed per-key rate limiting (bypassed cleanly in `NODE_ENV=test`).
 */
export async function authenticatePartnerApiKey(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const rawKey = req.header('x-api-key')?.trim();
  if (!rawKey) {
    res.status(401).json({ error: 'Missing X-API-Key header' });
    return;
  }

  const keyHash = hashApiKey(rawKey);
  const apiKey = await prisma.vendorApiKey.findUnique({
    where: { keyHash },
    include: {
      vendor: {
        select: { id: true, role: true, kycStatus: true, isActive: true },
      },
    },
  });

  if (!apiKey || !apiKey.isActive || apiKey.revokedAt !== null || !apiKey.vendor.isActive) {
    res.status(401).json({ error: 'Invalid or revoked API key' });
    return;
  }

  if (apiKey.vendor.role !== 'VENDOR' || apiKey.vendor.kycStatus !== 'APPROVED') {
    res.status(403).json({ error: 'Partner API requires an approved Vendor KYC account' });
    return;
  }

  if (process.env.NODE_ENV !== 'test') {
    try {
      const client = getCacheRedisClient();
      if (client.status === 'wait') {
        await client.connect();
      }
      const redisKey = `rl:partner:${apiKey.id}`;
      const count = await client.incr(redisKey);
      if (count === 1) {
        await client.pexpire(redisKey, PARTNER_RATE_LIMIT_WINDOW_MS);
      }
      if (count > PARTNER_RATE_LIMIT_MAX) {
        const pttl = await client.pttl(redisKey);
        const retryAfterSec = Math.max(
          1,
          Math.ceil((pttl > 0 ? pttl : PARTNER_RATE_LIMIT_WINDOW_MS) / 1000),
        );
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({ error: 'Partner API rate limit exceeded' });
        return;
      }
    } catch {
      // Fail-open when Redis is unavailable
    }
  }

  req.partnerVendor = {
    userId: apiKey.vendor.id,
    apiKeyId: apiKey.id,
  };

  void prisma.vendorApiKey
    .update({
      where: { id: apiKey.id },
      data: { lastUsedAt: new Date() },
    })
    .catch(() => {});

  next();
}
