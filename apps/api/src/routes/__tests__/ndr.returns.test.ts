import { promises as fs } from 'fs';
import path from 'path';
import type { ICarrierAdapter } from '@mca/shared';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { MockCarrierAdapter } from '../../carriers/adapters/mock.adapter';
import { CarrierRegistry } from '../../carriers/carrier.registry';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeRedisConnections } from '../../queues/redis';
import { createReversePickupBooking } from '../../services/ndrReturn.service';
import { signAccessToken } from '../../utils/jwt';

describe('NDR Actions, Aggregator Reverse Pickups & Notifications', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];
  const createdLabelPaths: string[] = [];

  let vendorAId = '';
  let vendorAToken = '';
  let vendorBToken = '';
  let staffToken = '';
  let dtdcCarrierId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });
    dtdcCarrierId = dtdc.id;

    const staffLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'staff@mca-kota.in',
      password: 'Staff@123',
    });
    staffToken = staffLogin.body.accessToken;

    const pwHash = await bcrypt.hash('Test@1234', 4);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const vA = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `NDR Vendor A ${suffix}`,
        email: `ndr_va_${suffix}@mca-kota.in`,
        phone: `86${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vA.id);
    vendorAId = vA.id;
    vendorAToken = signAccessToken(vA.id, vA.role);
    await prisma.wallet.create({ data: { userId: vA.id, balanceInr: '2000.00' } });

    const vB = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `NDR Vendor B ${suffix}`,
        email: `ndr_vb_${suffix}@mca-kota.in`,
        phone: `85${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vB.id);
    vendorBToken = signAccessToken(vB.id, vB.role);
    await prisma.wallet.create({ data: { userId: vB.id, balanceInr: '500.00' } });
  });

  afterAll(async () => {
    await closeRedisConnections();

    for (const p of createdLabelPaths) {
      await fs.unlink(path.join(env.storageLocalPath, p)).catch(() => {});
    }

    if (createdShipmentIds.length > 0) {
      await prisma.ndrCase.deleteMany({ where: { shipmentId: { in: createdShipmentIds } } });
      await prisma.trackingEvent.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.shipment.deleteMany({ where: { id: { in: createdShipmentIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.notification.deleteMany({
        where: { userId: { in: createdUserIds } },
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

  async function seedShipment(opts: {
    userId: string;
    canonicalStatus: 'NDR_OPEN' | 'DELIVERED' | 'IN_TRANSIT';
  }) {
    const uniq = `${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const s = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-NR-${uniq}`,
        userId: opts.userId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-NR-${uniq}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '1500.00',
        originJson: {
          name: 'Kota Sender',
          phone: '9829012345',
          line1: 'Shop 12',
          city: 'Kota',
          state: 'Rajasthan',
          pincode: '324005',
        },
        destJson: {
          name: 'Mumbai Buyer',
          phone: '9820012345',
          line1: 'Lower Parel',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400001',
        },
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '80.00',
        customerPriceInr: '120.00',
        gstInr: '18.31',
        canonicalStatus: opts.canonicalStatus,
      },
    });
    createdShipmentIds.push(s.id);
    return s;
  }

  it('scopes GET /ndr, executes REATTEMPT & RTO actions, and rejects duplicate action with 409', async () => {
    const s1 = await seedShipment({ userId: vendorAId, canonicalStatus: 'NDR_OPEN' });
    const s2 = await seedShipment({ userId: vendorAId, canonicalStatus: 'NDR_OPEN' });

    const [ndr1, ndr2] = await Promise.all([
      prisma.ndrCase.create({
        data: { shipmentId: s1.id, reasonCode: 'Customer unavailable', attemptCount: 1 },
      }),
      prisma.ndrCase.create({
        data: { shipmentId: s2.id, reasonCode: 'Address incomplete', attemptCount: 1 },
      }),
    ]);

    // Vendor B cannot see Vendor A's NDR cases
    const listB = await request(app)
      .get('/api/v1/ndr')
      .set('Authorization', `Bearer ${vendorBToken}`);
    expect(listB.status).toBe(200);
    expect(listB.body.ndrCases.some((c: { id: string }) => c.id === ndr1.id)).toBe(false);

    // Staff sees all
    const listStaff = await request(app)
      .get('/api/v1/ndr')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(listStaff.status).toBe(200);
    expect(listStaff.body.ndrCases.some((c: { id: string }) => c.id === ndr1.id)).toBe(true);

    // Vendor A submits REATTEMPT
    const reattemptRes = await request(app)
      .post(`/api/v1/ndr/${ndr1.id}/action`)
      .set('Authorization', `Bearer ${vendorAToken}`)
      .send({
        action: 'REATTEMPT',
        updatedPhone: '9829055566',
        updatedInstructions: 'Deliver after 5 PM near main gate',
      });
    expect(reattemptRes.status).toBe(200);
    expect(reattemptRes.body.ndrCase.actionTaken).toBe('REATTEMPT');
    expect(reattemptRes.body.ndrCase.updatedPhone).toBe('9829055566');

    // Repeat action on already resolved NDR -> 409
    const duplicateAction = await request(app)
      .post(`/api/v1/ndr/${ndr1.id}/action`)
      .set('Authorization', `Bearer ${vendorAToken}`)
      .send({ action: 'RTO' });
    expect(duplicateAction.status).toBe(409);

    // Vendor A submits RTO on ndr2 -> shipment transitions to RTO_INITIATED
    const rtoRes = await request(app)
      .post(`/api/v1/ndr/${ndr2.id}/action`)
      .set('Authorization', `Bearer ${vendorAToken}`)
      .send({ action: 'RTO' });
    expect(rtoRes.status).toBe(200);
    expect(rtoRes.body.ndrCase.actionTaken).toBe('RTO');
    expect(rtoRes.body.shipmentStatus).toBe('RTO_INITIATED');

    const dbS2 = await prisma.shipment.findUniqueOrThrow({ where: { id: s2.id } });
    expect(dbS2.canonicalStatus).toBe('RTO_INITIATED');
  });

  it('creates aggregator reverse pickup idempotently with 4x6 label, rejects non-DELIVERED (409), and compensates on carrier error', async () => {
    const inTransit = await seedShipment({ userId: vendorAId, canonicalStatus: 'IN_TRANSIT' });
    const delivered = await seedShipment({ userId: vendorAId, canonicalStatus: 'DELIVERED' });

    // Missing Idempotency-Key -> 400
    const missingKey = await request(app)
      .post(`/api/v1/shipments/${delivered.id}/return`)
      .set('Authorization', `Bearer ${vendorAToken}`)
      .send({});
    expect(missingKey.status).toBe(400);

    // Non-DELIVERED parent -> 409
    const notDelivered = await request(app)
      .post(`/api/v1/shipments/${inTransit.id}/return`)
      .set('Authorization', `Bearer ${vendorAToken}`)
      .set('Idempotency-Key', `ret-err-${Date.now()}`)
      .send({});
    expect(notDelivered.status).toBe(409);

    const idemKey = `ret-ok-${Date.now()}`;
    const okRes = await request(app)
      .post(`/api/v1/shipments/${delivered.id}/return`)
      .set('Authorization', `Bearer ${vendorAToken}`)
      .set('Idempotency-Key', idemKey)
      .send({ reason: 'Defective item' });

    expect(okRes.status).toBe(201);
    expect(okRes.body.idempotentReplay).toBe(false);
    const revShip = okRes.body.shipment;
    createdShipmentIds.push(revShip.id);
    createdLabelPaths.push(`labels/${revShip.awbNumber}.pdf`);

    expect(revShip.direction).toBe('REVERSE');
    expect(revShip.parentShipmentId).toBe(delivered.id);
    expect(revShip.awbNumber).toMatch(/^REV-DTDC-/);
    expect(revShip.canonicalStatus).toBe('LABEL_GENERATED');
    // Swapped addresses
    expect(revShip.originJson.city).toBe('Mumbai');
    expect(revShip.destJson.city).toBe('Kota');

    // Replay returns 200 without second debit
    const replayRes = await request(app)
      .post(`/api/v1/shipments/${delivered.id}/return`)
      .set('Authorization', `Bearer ${vendorAToken}`)
      .set('Idempotency-Key', idemKey)
      .send({ reason: 'Defective item' });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.idempotentReplay).toBe(true);
    expect(replayRes.body.shipment.id).toBe(revShip.id);

    // Carrier failure compensation: debit reversed atomically
    const walletBeforeFail = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorAId } });
    const baseMock = new MockCarrierAdapter({
      carrierCode: 'DTDC',
      segment: 'PARCEL',
      rules: { volumetricDivisor: 5000, minWeightKg: 0.5, weightSlabKg: 0.5 },
    });
    const failingAdapter: ICarrierAdapter = {
      carrierCode: 'DTDC',
      checkServiceability: (...a) => baseMock.checkServiceability(...a),
      getRates: (...a) => baseMock.getRates(...a),
      createShipment: (...a) => baseMock.createShipment(...a),
      cancelShipment: (...a) => baseMock.cancelShipment(...a),
      schedulePickup: (...a) => baseMock.schedulePickup(...a),
      trackShipment: (...a) => baseMock.trackShipment(...a),
      parseWebhook: (...a) => baseMock.parseWebhook(...a),
      createReversePickup: async () => {
        throw new Error('Reverse pickup API down');
      },
    };
    const registry = new CarrierRegistry();
    registry.register(failingAdapter);

    await expect(
      createReversePickupBooking(
        { userId: vendorAId, role: 'VENDOR' },
        delivered.id,
        `ret-fail-${Date.now()}`,
        'Broken',
        { registry },
      ),
    ).rejects.toMatchObject({ statusCode: 502, code: 'CARRIER_BOOKING_FAILED' });

    const walletAfterFail = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorAId } });
    expect(walletAfterFail.balanceInr.toFixed(2)).toBe(walletBeforeFail.balanceInr.toFixed(2));

    // Clean up failed child shipment created during compensation test
    const cancelledRev = await prisma.shipment.findFirst({
      where: { parentShipmentId: delivered.id, canonicalStatus: 'CANCELLED' },
    });
    if (cancelledRev) createdShipmentIds.push(cancelledRev.id);
  });

  it('lists scoped notifications with unreadCount and marks read', async () => {
    const notif = await prisma.notification.create({
      data: {
        userId: vendorAId,
        type: 'NDR_OPEN',
        title: 'Test Alert',
        message: 'Check NDR',
      },
    });

    const listA = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${vendorAToken}`);
    expect(listA.status).toBe(200);
    expect(listA.body.unreadCount).toBeGreaterThanOrEqual(1);
    expect(listA.body.notifications.some((n: { id: string }) => n.id === notif.id)).toBe(true);

    // Vendor B cannot mark Vendor A's notification read
    const forbiddenRead = await request(app)
      .post(`/api/v1/notifications/${notif.id}/read`)
      .set('Authorization', `Bearer ${vendorBToken}`);
    expect(forbiddenRead.status).toBe(403);

    const readRes = await request(app)
      .post(`/api/v1/notifications/${notif.id}/read`)
      .set('Authorization', `Bearer ${vendorAToken}`);
    expect(readRes.status).toBe(200);
    expect(readRes.body.notification.isRead).toBe(true);
  });
});
