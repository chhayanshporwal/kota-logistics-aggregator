import { Router } from 'express';
import type { PublicTrackingDto } from '@mca/shared';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { createIpRateLimiter } from '../middleware/rateLimit';
import { getCacheRedisClient } from '../queues/redis';
import { wrap } from '../utils/asyncWrap';

const router = Router();

const IDENTIFIER_REGEX = /^[A-Za-z0-9_-]{2,80}$/;

export const trackRateLimiter = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  keyPrefix: 'track',
});

function buildCacheKey(identifier: string): string {
  return `track:${identifier.trim().toUpperCase()}`;
}

async function readTrackingCache(key: string): Promise<PublicTrackingDto | null> {
  try {
    const client = getCacheRedisClient();
    if (client.status === 'wait') {
      await client.connect();
    }
    const raw = await client.get(key);
    if (!raw) return null;
    return JSON.parse(raw) as PublicTrackingDto;
  } catch {
    return null;
  }
}

async function writeTrackingCache(
  identifiers: Array<string | null | undefined>,
  payload: PublicTrackingDto,
): Promise<void> {
  const ttl = Math.max(1, Math.round(env.trackCacheTtlSec));
  const keys = Array.from(
    new Set(
      identifiers
        .filter((id): id is string => Boolean(id && id.trim().length > 0))
        .map(buildCacheKey),
    ),
  );
  if (keys.length === 0) return;

  try {
    const client = getCacheRedisClient();
    if (client.status === 'wait') {
      await client.connect();
    }
    const serialized = JSON.stringify(payload);
    await Promise.all(keys.map((k) => client.set(k, serialized, 'EX', ttl)));
  } catch {
    // Fail-open: cache write errors never fail the public tracking response
  }
}

function extractCityState(jsonVal: unknown): { city: string; state: string } {
  const obj = (jsonVal ?? {}) as Record<string, unknown>;
  return {
    city: typeof obj.city === 'string' && obj.city.trim() ? obj.city.trim() : '—',
    state: typeof obj.state === 'string' && obj.state.trim() ? obj.state.trim() : '—',
  };
}

router.get(
  '/:identifier',
  trackRateLimiter.middleware,
  wrap(async (req, res) => {
    const rawId = String(req.params.identifier ?? '').trim();
    if (!IDENTIFIER_REGEX.test(rawId)) {
      res.status(400).json({
        error: 'Provide a valid Order Number or AWB identifier (2-80 alphanumeric characters).',
      });
      return;
    }

    const cacheKey = buildCacheKey(rawId);
    const cached = await readTrackingCache(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const shipment = await prisma.shipment.findFirst({
      where: {
        OR: [
          { orderNumber: { equals: rawId, mode: 'insensitive' } },
          { awbNumber: { equals: rawId, mode: 'insensitive' } },
        ],
      },
      include: {
        carrier: { select: { code: true, name: true } },
        trackingEvents: {
          orderBy: [{ eventTimestamp: 'asc' }, { id: 'asc' }],
        },
      },
    });

    if (!shipment) {
      res.status(404).json({
        error: `No shipment found for identifier "${rawId}"`,
      });
      return;
    }

    const origin = extractCityState(shipment.originJson);
    const dest = extractCityState(shipment.destJson);
    const latestEvent =
      shipment.trackingEvents.length > 0
        ? shipment.trackingEvents[shipment.trackingEvents.length - 1]
        : null;

    // Strictly construct redacted public DTO — never expose PII, e-Way Bill, or pricing
    const dto: PublicTrackingDto = {
      orderNumber: shipment.orderNumber,
      awbNumber: shipment.awbNumber,
      carrierCode: shipment.carrier.code,
      carrierName: shipment.carrier.name,
      serviceType: shipment.serviceType,
      fulfillmentMode: shipment.fulfillmentMode,
      direction: shipment.direction,
      canonicalStatus: shipment.canonicalStatus,
      passThroughEdd: shipment.passThroughEdd,
      originCity: origin.city,
      originState: origin.state,
      destinationCity: dest.city,
      destinationState: dest.state,
      currentLocation: latestEvent?.location ?? null,
      lastTrackedAt: shipment.lastTrackedAt ? shipment.lastTrackedAt.toISOString() : null,
      trackingEvents: shipment.trackingEvents.map((ev) => ({
        id: ev.id,
        canonicalStatus: ev.canonicalStatus,
        rawCarrierStatus: ev.rawCarrierStatus,
        location: ev.location,
        remarks: ev.remarks,
        eventTimestamp: ev.eventTimestamp.toISOString(),
        source: ev.source,
      })),
      updatedAt: shipment.updatedAt.toISOString(),
    };

    await writeTrackingCache([shipment.orderNumber, shipment.awbNumber], dto);
    res.json(dto);
  }),
);

export { router as trackRouter };
