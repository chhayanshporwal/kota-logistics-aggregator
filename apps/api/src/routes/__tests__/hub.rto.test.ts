import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeRedisConnections } from '../../queues/redis';
import { processTrackingEvents } from '../../services/tracking.service';
import { signAccessToken } from '../../utils/jwt';

describe('Hub RTO Inward, Vendor Handover & External Returns (/api/v1/hub/*)', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];

  let staffToken = '';
  let vendorId = '';
  let vendorToken = '';
  let dtdcCarrierId = '';
  let delhiveryCarrierId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const [dtdc, delhivery] = await Promise.all([
      prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } }),
      prisma.carrier.findUniqueOrThrow({ where: { code: 'DELHIVERY' } }),
    ]);
    dtdcCarrierId = dtdc.id;
    delhiveryCarrierId = delhivery.id;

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
        name: `RTO Vendor ${suffix}`,
        email: `rto_vendor_${suffix}@mca-kota.in`,
        phone: `84${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id);
    vendorId = vendor.id;
    vendorToken = signAccessToken(vendor.id, vendor.role);
    await prisma.wallet.create({ data: { userId: vendor.id, balanceInr: '50.00' } });
  });

  afterAll(async () => {
    await closeRedisConnections();

    if (createdShipmentIds.length > 0) {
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

  it('scans RTO inward idempotently (same rto:<id> key as webhook), prevents double-debit, and hands over to vendor', async () => {
    const uniq = `${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const awb = `DELHIVERY-RTOH-${uniq}`;
    // Delhivery preset rtoChargePct = 90%. customerPrice = 236.00, codFee = 36.00 -> basis = 200.00 -> 180.00
    const s = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-RTOH-${uniq}`,
        userId: vendorId,
        carrierId: delhiveryCarrierId,
        awbNumber: awb,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'COD',
        codAmount: '500.00',
        declaredValue: '1000.00',
        originJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
        destJson: { city: 'Mumbai', state: 'Maharashtra', pincode: '400001' },
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '150.00',
        codFeeInr: '36.00',
        customerPriceInr: '236.00',
        gstInr: '36.00',
        canonicalStatus: 'RTO_IN_TRANSIT',
      },
    });
    createdShipmentIds.push(s.id);

    // Terminal DELIVERED shipment -> 409 on rto-inward
    const delivered = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-DELV-${uniq}`,
        userId: vendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-DELV-${uniq}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '500.00',
        originJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
        destJson: { city: 'Delhi', state: 'Delhi', pincode: '110001' },
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '60.00',
        customerPriceInr: '90.00',
        gstInr: '13.73',
        canonicalStatus: 'DELIVERED',
      },
    });
    createdShipmentIds.push(delivered.id);

    const terminalErr = await request(app)
      .post('/api/v1/hub/scan/rto-inward')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ identifier: delivered.awbNumber });
    expect(terminalErr.status).toBe(409);

    // Webhook emits RTO_RECEIVED_AT_HUB first -> debits 180.00 (balance 50 - 180 = -130)
    await processTrackingEvents([
      {
        awbNumber: awb,
        canonicalStatus: 'RTO_RECEIVED_AT_HUB',
        rawCarrierStatus: 'RTO_RECEIVED_AT_HUB',
        location: 'Kota Hub, RJ',
        eventTimestamp: '2026-01-16T10:00:00.000Z',
        source: 'WEBHOOK',
      },
    ]);

    // Attempting hub rto-inward after already RTO_RECEIVED_AT_HUB rejects with 409 (no double debit)
    const hubRepeat = await request(app)
      .post('/api/v1/hub/scan/rto-inward')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ identifier: awb });
    expect(hubRepeat.status).toBe(409);

    // Also test direct Hub RTO inward scan on a second shipment
    const s2 = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-RTOH2-${uniq}`,
        userId: vendorId,
        carrierId: delhiveryCarrierId,
        awbNumber: `DELHIVERY-RTOH2-${uniq}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'COD',
        codAmount: '500.00',
        declaredValue: '1000.00',
        originJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
        destJson: { city: 'Mumbai', state: 'Maharashtra', pincode: '400001' },
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '150.00',
        codFeeInr: '36.00',
        customerPriceInr: '236.00',
        gstInr: '36.00',
        canonicalStatus: 'RTO_IN_TRANSIT',
      },
    });
    createdShipmentIds.push(s2.id);

    const hubScan2 = await request(app)
      .post('/api/v1/hub/scan/rto-inward')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ identifier: s2.awbNumber });
    expect(hubScan2.status).toBe(200);
    expect(hubScan2.body.rtoDebitedInr).toBe('180.00');
    expect(hubScan2.body.shipment.canonicalStatus).toBe('RTO_RECEIVED_AT_HUB');

    // Handover to vendor
    const handoverRes = await request(app)
      .post('/api/v1/hub/scan/rto-handover')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ identifier: s2.awbNumber });
    expect(handoverRes.status).toBe(200);
    expect(handoverRes.body.shipment.canonicalStatus).toBe('RTO_DELIVERED_TO_VENDOR');

    // /track reflects RTO_DELIVERED_TO_VENDOR
    const trackRes = await request(app).get(`/api/v1/track/${s2.awbNumber}`);
    expect(trackRes.status).toBe(200);
    expect(trackRes.body.canonicalStatus).toBe('RTO_DELIVERED_TO_VENDOR');
  });

  it('logs external vendor-label return, bills hubHandlingFee + 18% GST, rejects duplicate AWB, and queues in pending-handover', async () => {
    // Non-hub role -> 403
    const forbidden = await request(app)
      .post('/api/v1/hub/returns/external')
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({
        vendorUserId: vendorId,
        carrierId: dtdcCarrierId,
        externalAwb: 'AMZ-RET-001',
        actualWeightKg: 0.75,
      });
    expect(forbidden.status).toBe(403);

    const extAwb = `AMZ-RET-${Date.now()}`;
    const res = await request(app)
      .post('/api/v1/hub/returns/external')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        vendorUserId: vendorId,
        carrierId: dtdcCarrierId,
        externalAwb: extAwb,
        actualWeightKg: 0.75,
        notes: 'Amazon seller drop-off',
      });

    expect(res.status).toBe(201);
    createdShipmentIds.push(res.body.shipment.id);

    // DTDC preset hubHandlingFee = 15.00 -> +18% GST (2.70) = 17.70
    expect(res.body.chargedInr).toBe('17.70');
    expect(res.body.shipment.isExternalReturn).toBe(true);
    expect(res.body.shipment.direction).toBe('REVERSE');
    expect(res.body.shipment.canonicalStatus).toBe('RECEIVED_AT_HUB');

    // Duplicate externalAwb -> 409
    const dup = await request(app)
      .post('/api/v1/hub/returns/external')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        vendorUserId: vendorId,
        carrierId: dtdcCarrierId,
        externalAwb: extAwb,
        actualWeightKg: 0.75,
      });
    expect(dup.status).toBe(409);

    // Appears in Slice 5 pending-handover queue
    const pending = await request(app)
      .get('/api/v1/hub/pending-handover')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(pending.status).toBe(200);
    const dtdcGroup = pending.body.groups.find(
      (g: { carrierId: string }) => g.carrierId === dtdcCarrierId,
    );
    expect(
      dtdcGroup.shipments.some((item: { awbNumber: string }) => item.awbNumber === extAwb),
    ).toBe(true);
  });
});
