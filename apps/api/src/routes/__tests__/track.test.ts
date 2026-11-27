import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeRedisConnections, getCacheRedisClient } from '../../queues/redis';
import { processTrackingEvents } from '../../services/tracking.service';
import { trackRateLimiter } from '../track.routes';

describe('Public White-Label Tracking API (/api/v1/track)', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];

  let vendorId = '';
  let dtdcCarrierId = '';

  const piiSecrets = {
    senderName: 'Ramesh Agarwal Secret',
    senderPhone: '9829099988',
    senderLine1: '45B Secret Gumanpura Road',
    receiverName: 'Priya Deshmukh Secret',
    receiverPhone: '9820077766',
    receiverLine1: '99 Secret Bandra West',
    ewayBillNo: '887766554433',
    customerPriceInr: '456.78',
    codAmount: '1250.00',
  };

  let orderNumber = '';
  let awbNumber = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });
    dtdcCarrierId = dtdc.id;

    const pwHash = await bcrypt.hash('Test@1234', 4);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const vendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Track Vendor ${suffix}`,
        email: `track_vendor_${suffix}@mca-kota.in`,
        phone: `92${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id);
    vendorId = vendor.id;

    orderNumber = `MCA-TRK-${Date.now()}`;
    awbNumber = `DTDC-PUB-${Date.now()}`;

    const shipment = await prisma.shipment.create({
      data: {
        orderNumber,
        userId: vendorId,
        carrierId: dtdcCarrierId,
        awbNumber,
        direction: 'FORWARD',
        serviceType: 'AIR',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'COD',
        codAmount: piiSecrets.codAmount,
        declaredValue: '65000.00',
        ewayBillNo: piiSecrets.ewayBillNo,
        originJson: {
          name: piiSecrets.senderName,
          phone: piiSecrets.senderPhone,
          line1: piiSecrets.senderLine1,
          city: 'Kota',
          state: 'Rajasthan',
          pincode: '324005',
        },
        destJson: {
          name: piiSecrets.receiverName,
          phone: piiSecrets.receiverPhone,
          line1: piiSecrets.receiverLine1,
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400001',
        },
        declaredWeightKg: '1.500',
        chargeableWeightKg: '1.500',
        carrierCostInr: '320.00',
        codFeeInr: '30.00',
        customerPriceInr: piiSecrets.customerPriceInr,
        gstInr: '69.68',
        passThroughEdd: '2-3 business days',
        canonicalStatus: 'LABEL_GENERATED',
      },
    });
    createdShipmentIds.push(shipment.id);

    await prisma.trackingEvent.create({
      data: {
        shipmentId: shipment.id,
        canonicalStatus: 'LABEL_GENERATED',
        rawCarrierStatus: 'LABEL_GENERATED',
        location: 'Kota Hub, RJ',
        remarks: 'AWB generated at Kota Hub',
        eventTimestamp: new Date('2026-01-10T09:00:00.000Z'),
        source: 'HUB_SCAN',
        rawPayload: { internalSecretField: 'do-not-leak' },
      },
    });
  });

  afterEach(() => {
    trackRateLimiter.configure({ windowMs: 60_000, maxRequests: 60 });
    trackRateLimiter.reset();
  });

  afterAll(async () => {
    try {
      const redis = getCacheRedisClient();
      if (redis.status === 'wait') await redis.connect();
      await redis.del(
        `track:${orderNumber.toUpperCase()}`,
        `track:${awbNumber.toUpperCase()}`,
      );
    } catch {
      // ignore
    }
    await closeRedisConnections();

    if (createdShipmentIds.length > 0) {
      await prisma.trackingEvent.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.shipment.deleteMany({
        where: { id: { in: createdShipmentIds } },
      });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it('looks up by orderNumber or awbNumber (case-insensitive) and strictly redacts PII & financials', async () => {
    const byOrder = await request(app).get(`/api/v1/track/${orderNumber.toLowerCase()}`);
    expect(byOrder.status).toBe(200);
    expect(byOrder.body).toMatchObject({
      orderNumber,
      awbNumber,
      carrierCode: 'DTDC',
      carrierName: 'DTDC',
      serviceType: 'AIR',
      fulfillmentMode: 'HUB_DROP',
      originCity: 'Kota',
      originState: 'Rajasthan',
      destinationCity: 'Mumbai',
      destinationState: 'Maharashtra',
      passThroughEdd: '2-3 business days',
      canonicalStatus: 'LABEL_GENERATED',
      currentLocation: 'Kota Hub, RJ',
    });
    expect(byOrder.body.trackingEvents).toHaveLength(1);

    const serialized = JSON.stringify(byOrder.body);
    for (const secret of [...Object.values(piiSecrets), 'internalSecretField']) {
      expect(serialized).not.toContain(secret);
    }

    const byAwb = await request(app).get(`/api/v1/track/${awbNumber}`);
    expect(byAwb.status).toBe(200);
    expect(byAwb.body.orderNumber).toBe(orderNumber);
  });

  it('caches tracking payload in Redis and evicts cache when processTrackingEvents records a new scan', async () => {
    const redis = getCacheRedisClient();
    if (redis.status === 'wait') await redis.connect();

    const first = await request(app).get(`/api/v1/track/${awbNumber}`);
    expect(first.status).toBe(200);

    const cachedRaw = await redis.get(`track:${awbNumber.toUpperCase()}`);
    expect(cachedRaw).not.toBeNull();
    expect(JSON.parse(cachedRaw!).canonicalStatus).toBe('LABEL_GENERATED');

    // Webhook / worker writes a new tracking event -> cache keys must be evicted
    await processTrackingEvents([
      {
        awbNumber,
        canonicalStatus: 'IN_TRANSIT',
        rawCarrierStatus: 'IT',
        location: 'Jaipur Transit Hub, RJ',
        remarks: 'Departed Jaipur',
        eventTimestamp: '2026-01-10T16:00:00.000Z',
        source: 'WEBHOOK',
      },
    ]);

    expect(await redis.get(`track:${awbNumber.toUpperCase()}`)).toBeNull();
    expect(await redis.get(`track:${orderNumber.toUpperCase()}`)).toBeNull();

    const refreshed = await request(app).get(`/api/v1/track/${orderNumber}`);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.canonicalStatus).toBe('IN_TRANSIT');
    expect(refreshed.body.currentLocation).toBe('Jaipur Transit Hub, RJ');
    expect(refreshed.body.trackingEvents).toHaveLength(2);
  });

  it('returns 404 for unknown identifier and 400 for malformed identifier', async () => {
    const unknown = await request(app).get('/api/v1/track/MCA-DOES-NOT-EXIST');
    expect(unknown.status).toBe(404);

    const invalid = await request(app).get('/api/v1/track/x');
    expect(invalid.status).toBe(400);
  });

  it('enforces IP rate limiting (429)', async () => {
    trackRateLimiter.configure({ windowMs: 60_000, maxRequests: 2 });

    expect((await request(app).get(`/api/v1/track/${awbNumber}`)).status).toBe(200);
    expect((await request(app).get(`/api/v1/track/${awbNumber}`)).status).toBe(200);

    const limited = await request(app).get(`/api/v1/track/${awbNumber}`);
    expect(limited.status).toBe(429);
  });
});
