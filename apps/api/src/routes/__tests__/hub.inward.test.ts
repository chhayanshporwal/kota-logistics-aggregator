import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeRedisConnections, getCacheRedisClient } from '../../queues/redis';
import { createShipmentBooking } from '../../services/shipment.service';
import { signAccessToken } from '../../utils/jwt';

const ORIGIN_KOTA = {
  name: 'Kota Sender',
  phone: '9829012345',
  line1: 'Shop 12, Vigyan Nagar',
  city: 'Kota',
  state: 'Rajasthan',
  pincode: '324005',
};

const DEST_MUMBAI = {
  name: 'Mumbai Receiver',
  phone: '9820012345',
  line1: '42 Lower Parel West',
  city: 'Mumbai',
  state: 'Maharashtra',
  pincode: '400001',
};

describe('Kota Hub Inward Scan & Weight Discrepancy (/api/v1/hub/scan/inward)', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];

  let staffToken = '';
  let vendorId = '';
  let vendorToken = '';
  let retailId = '';
  let retailToken = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);

    const staffLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'staff@mca-kota.in',
      password: 'Staff@123',
    });
    staffToken = staffLogin.body.accessToken;

    const pwHash = await bcrypt.hash('Test@1234', 4);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const vendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Hub Vendor ${suffix}`,
        email: `hub_vendor_${suffix}@mca-kota.in`,
        phone: `91${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id);
    vendorId = vendor.id;
    vendorToken = signAccessToken(vendor.id, vendor.role);
    await prisma.wallet.create({ data: { userId: vendor.id, balanceInr: '5000.00' } });

    const retail = await prisma.user.create({
      data: {
        role: 'RETAIL_CUSTOMER',
        name: `Hub Retail ${suffix}`,
        email: `hub_retail_${suffix}@mca-kota.in`,
        phone: `90${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(retail.id);
    retailId = retail.id;
    retailToken = signAccessToken(retail.id, retail.role);
    await prisma.wallet.create({ data: { userId: retail.id, balanceInr: '5000.00' } });
  });

  afterAll(async () => {
    await closeRedisConnections();

    if (createdShipmentIds.length > 0) {
      await prisma.gstInvoice.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.weightDiscrepancy.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.trackingEvent.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.shipment.deleteMany({
        where: { id: { in: createdShipmentIds } },
      });
    }
    if (createdUserIds.length > 0) {
      await prisma.notification.deleteMany({
        where: { OR: [{ userId: { in: createdUserIds } }, { targetRole: 'SUPER_ADMIN' }] },
      });
      const wallets = await prisma.wallet.findMany({
        where: { userId: { in: createdUserIds } },
        select: { id: true },
      });
      const walletIds = wallets.map((w) => w.id);
      if (walletIds.length > 0) {
        await prisma.walletLedger.deleteMany({ where: { walletId: { in: walletIds } } });
        await prisma.wallet.deleteMany({ where: { id: { in: walletIds } } });
      }
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it('enforces RBAC: rejects RETAIL_CUSTOMER and VENDOR with 403', async () => {
    const r1 = await request(app)
      .post('/api/v1/hub/scan/inward')
      .set('Authorization', `Bearer ${retailToken}`)
      .send({ identifier: 'DTDC-12345', actualWeightKg: 1.0 });
    expect(r1.status).toBe(403);

    const r2 = await request(app)
      .post('/api/v1/hub/scan/inward')
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ identifier: 'DTDC-12345', actualWeightKg: 1.0 });
    expect(r2.status).toBe(403);
  });

  it('scans within tolerance cleanly, transitions to RECEIVED_AT_HUB, and evicts Redis /track cache', async () => {
    const booking = await createShipmentBooking(
      { userId: vendorId, role: 'VENDOR' },
      `hub-ok-${Date.now()}`,
      {
        carrierCode: 'DTDC',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValueInr: 1000,
        weightKg: 0.5,
        shipmentType: 'PARCEL',
        origin: ORIGIN_KOTA,
        destination: DEST_MUMBAI,
      },
    );
    createdShipmentIds.push(booking.shipment.id);
    const awb = booking.shipment.awbNumber!;

    // Prime Redis track cache before inward scan
    const cachedBefore = await request(app).get(`/api/v1/track/${awb}`);
    expect(cachedBefore.status).toBe(200);
    expect(cachedBefore.body.canonicalStatus).toBe('LABEL_GENERATED');

    const redis = getCacheRedisClient();
    if (redis.status === 'wait') await redis.connect();
    expect(await redis.get(`track:${awb.toUpperCase()}`)).not.toBeNull();

    // 0.55 kg actual vs 0.50 kg declared rounds to 1.000 kg? Wait: 0.55 kg with 0.50 slab rounds to 1.0 kg!
    // Instead test exact 0.50 kg dead weight within tolerance (0.50 kg)
    const scanRes = await request(app)
      .post('/api/v1/hub/scan/inward')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ identifier: awb, actualWeightKg: 0.5 });

    expect(scanRes.status).toBe(200);
    expect(scanRes.body.discrepancy).toBeNull();
    expect(scanRes.body.shipment.canonicalStatus).toBe('RECEIVED_AT_HUB');
    expect(scanRes.body.shipment.actualHubWeightKg).toBe('0.500');

    // Cache invalidated -> /track immediately returns RECEIVED_AT_HUB
    expect(await redis.get(`track:${awb.toUpperCase()}`)).toBeNull();
    const afterTrack = await request(app).get(`/api/v1/track/${awb}`);
    expect(afterTrack.status).toBe(200);
    expect(afterTrack.body.canonicalStatus).toBe('RECEIVED_AT_HUB');
  });

  it('flags overweight discrepancy, places atomic wallet hold, creates notifications, and blocks concurrent double-scan with 409', async () => {
    const booking = await createShipmentBooking(
      { userId: retailId, role: 'RETAIL_CUSTOMER' },
      `hub-over-${Date.now()}`,
      {
        carrierCode: 'DTDC',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValueInr: 1000,
        weightKg: 0.5,
        shipmentType: 'PARCEL',
        origin: ORIGIN_KOTA,
        destination: DEST_MUMBAI,
      },
    );
    createdShipmentIds.push(booking.shipment.id);
    const awb = booking.shipment.awbNumber!;

    const walletBefore = await prisma.wallet.findUniqueOrThrow({ where: { userId: retailId } });
    expect(walletBefore.holdAmountInr.toFixed(2)).toBe('0.00');

    // Fire two concurrent inward scans for the same AWB -> only 1 succeeds, other gets 409
    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/v1/hub/scan/inward')
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ identifier: awb, actualWeightKg: 2.0 }),
      request(app)
        .post('/api/v1/hub/scan/inward')
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ identifier: awb, actualWeightKg: 2.0 }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);

    const successBody = resA.status === 200 ? resA.body : resB.body;
    expect(successBody.shipment.canonicalStatus).toBe('RECEIVED_AT_HUB');
    expect(successBody.actualChargeableKg).toBe('2.000');
    expect(successBody.discrepancy).not.toBeNull();
    expect(Number(successBody.discrepancy.differentialInr)).toBeGreaterThan(0);

    const diffStr = successBody.discrepancy.differentialInr;
    const walletAfter = await prisma.wallet.findUniqueOrThrow({ where: { userId: retailId } });
    expect(walletAfter.holdAmountInr.toFixed(2)).toBe(diffStr);
    expect(successBody.wallet.availableBalanceInr).toBe(
      (Number(walletAfter.balanceInr) - Number(diffStr)).toFixed(2),
    );

    const notifs = await prisma.notification.findMany({
      where: { referenceId: booking.shipment.orderNumber, type: 'WEIGHT_DISCREPANCY' },
    });
    expect(notifs).toHaveLength(2);
    expect(notifs.some((n) => n.userId === retailId)).toBe(true);
    expect(notifs.some((n) => n.targetRole === 'SUPER_ADMIN')).toBe(true);

    // Public tracking page must never leak merchant billing holds or ₹ amounts in trackingEvents
    const publicTrack = await request(app).get(`/api/v1/track/${awb}`);
    expect(publicTrack.status).toBe(200);
    const eventsSerialized = JSON.stringify(publicTrack.body.trackingEvents).toLowerCase();
    expect(eventsSerialized).not.toContain('₹');
    expect(eventsSerialized).not.toContain('hold');
    expect(eventsSerialized).not.toContain('discrepancy');
  });
});
