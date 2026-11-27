import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { signMockWebhookPayload } from '../../carriers/adapters/mock.adapter';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeRedisConnections } from '../../queues/redis';
import { closeTrackingQueues, getCarrierWebhooksQueue } from '../../queues/tracking.queue';
import { processTrackingEvents } from '../../services/tracking.service';

describe('Carrier Webhooks & Idempotent Tracking Processor', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];
  let dtdcCarrierId = '';
  let delhiveryCarrierId = '';
  let vendorId = '';
  let zeroWalletUserId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);

    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });
    const delhivery = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DELHIVERY' } });
    dtdcCarrierId = dtdc.id;
    delhiveryCarrierId = delhivery.id;

    const pwHash = await bcrypt.hash('Test@1234', 4);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const vendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Webhook Vendor ${suffix}`,
        email: `wh_vendor_${suffix}@mca-kota.in`,
        phone: `95${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id);
    vendorId = vendor.id;
    await prisma.wallet.create({ data: { userId: vendor.id, balanceInr: '1000.00' } });

    const zeroUser = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Zero Balance Vendor ${suffix}`,
        email: `wh_zero_${suffix}@mca-kota.in`,
        phone: `94${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(zeroUser.id);
    zeroWalletUserId = zeroUser.id;
    await prisma.wallet.create({ data: { userId: zeroUser.id, balanceInr: '0.00' } });
  });

  afterAll(async () => {
    try {
      await getCarrierWebhooksQueue().obliterate({ force: true });
    } catch {
      // ignore if queue not initialized
    }
    await closeTrackingQueues();
    await closeRedisConnections();

    if (createdShipmentIds.length > 0) {
      await prisma.trackingEvent.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.ndrCase.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.shipment.deleteMany({
        where: { id: { in: createdShipmentIds } },
      });
    }

    if (createdUserIds.length > 0) {
      await prisma.notification.deleteMany({
        where: {
          OR: [{ userId: { in: createdUserIds } }, { targetRole: 'SUPER_ADMIN' }],
        },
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

  async function createTestShipment(opts: {
    userId: string;
    carrierId: string;
    awbNumber: string;
    orderNumber: string;
    customerPriceInr?: string;
    codFeeInr?: string | null;
    canonicalStatus?: 'LABEL_GENERATED' | 'OUT_FOR_DELIVERY' | 'RTO_IN_TRANSIT';
  }) {
    const s = await prisma.shipment.create({
      data: {
        orderNumber: opts.orderNumber,
        userId: opts.userId,
        carrierId: opts.carrierId,
        awbNumber: opts.awbNumber,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: opts.codFeeInr ? 'COD' : 'PREPAID',
        codAmount: opts.codFeeInr ? '500.00' : null,
        declaredValue: '1000.00',
        originJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
        destJson: { city: 'Mumbai', state: 'Maharashtra', pincode: '400001' },
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '120.00',
        codFeeInr: opts.codFeeInr ?? null,
        customerPriceInr: opts.customerPriceInr ?? '150.00',
        gstInr: '22.88',
        canonicalStatus: opts.canonicalStatus ?? 'LABEL_GENERATED',
      },
    });
    createdShipmentIds.push(s.id);
    return s;
  }

  it('rejects unknown carrier (404) and invalid/missing HMAC signature (401)', async () => {
    const payload = JSON.stringify({
      awb: 'DTDC-9999999999',
      status: 'IN_TRANSIT',
      timestamp: '2026-01-10T10:00:00.000Z',
    });
    const validSig = signMockWebhookPayload(payload);

    const unknownRes = await request(app)
      .post('/api/v1/webhooks/carrier/UNKNOWN_COURIER')
      .set('Content-Type', 'application/json')
      .set('x-carrier-signature', validSig)
      .send(payload);
    expect(unknownRes.status).toBe(404);

    const missingSigRes = await request(app)
      .post('/api/v1/webhooks/carrier/DTDC')
      .set('Content-Type', 'application/json')
      .send(payload);
    expect(missingSigRes.status).toBe(401);

    const badSigRes = await request(app)
      .post('/api/v1/webhooks/carrier/DTDC')
      .set('Content-Type', 'application/json')
      .set('x-carrier-signature', 'deadbeef')
      .send(payload);
    expect(badSigRes.status).toBe(401);
  });

  it('verifies exact rawBody whitespace-preserved HMAC and returns 200 OK immediately on enqueue', async () => {
    const rawAwb = `DTDC-RAW-${Date.now()}`;
    // Pretty-printed JSON with extra whitespace: re-serializing req.body would break HMAC
    const prettyRawBody = `{
  "awb": "${rawAwb}",
  "status": "IT",
  "location": "Jaipur Hub",
  "timestamp": "2026-01-10T11:00:00.000Z"
}`;
    const sig = signMockWebhookPayload(prettyRawBody);

    const queue = getCarrierWebhooksQueue();

    const res = await request(app)
      .post('/api/v1/webhooks/carrier/DTDC')
      .set('Content-Type', 'application/json')
      .set('x-carrier-signature', sig)
      .send(prettyRawBody);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'queued',
      carrierCode: 'DTDC',
      awbNumber: rawAwb,
      canonicalStatus: 'IN_TRANSIT',
    });

    const jobs = await queue.getJobs(['waiting', 'active', 'completed'], 0, 50);
    expect(jobs.some((j) => j.data?.event?.awbNumber === rawAwb)).toBe(true);
  });

  it('deduplicates identical events, advances LABEL_GENERATED -> IN_TRANSIT -> DELIVERED, and stores late events without regressing terminal state', async () => {
    const awb = `DTDC-TRK-${Date.now()}`;
    const shipment = await createTestShipment({
      userId: vendorId,
      carrierId: dtdcCarrierId,
      awbNumber: awb,
      orderNumber: `MCA-WH-${Date.now()}`,
    });

    const transitTs = '2026-01-11T09:00:00.000Z';
    const r1 = await processTrackingEvents([
      {
        awbNumber: awb,
        canonicalStatus: 'IN_TRANSIT',
        rawCarrierStatus: 'IT',
        location: 'Jaipur Hub',
        remarks: 'Departed Jaipur',
        eventTimestamp: transitTs,
        source: 'WEBHOOK',
      },
      // Duplicate event in same batch
      {
        awbNumber: awb,
        canonicalStatus: 'IN_TRANSIT',
        rawCarrierStatus: 'IT',
        location: 'Jaipur Hub',
        remarks: 'Departed Jaipur',
        eventTimestamp: transitTs,
        source: 'WEBHOOK',
      },
    ]);

    expect(r1[0]).toMatchObject({
      insertedCount: 1,
      skippedDuplicates: 1,
      finalStatus: 'IN_TRANSIT',
    });

    // Deliver
    await processTrackingEvents([
      {
        awbNumber: awb,
        canonicalStatus: 'DELIVERED',
        rawCarrierStatus: 'DLV',
        location: 'Mumbai',
        remarks: 'Delivered to consignee',
        eventTimestamp: '2026-01-12T14:00:00.000Z',
        source: 'WEBHOOK',
      },
    ]);

    // Late intermediate event arriving after DELIVERED: persisted in timeline, status stays DELIVERED
    const late = await processTrackingEvents([
      {
        awbNumber: awb,
        canonicalStatus: 'OUT_FOR_DELIVERY',
        rawCarrierStatus: 'OFD',
        location: 'Mumbai Local Hub',
        remarks: 'Out for delivery (delayed webhook)',
        eventTimestamp: '2026-01-12T08:00:00.000Z',
        source: 'WEBHOOK',
      },
    ]);
    expect(late[0]).toMatchObject({
      insertedCount: 1,
      finalStatus: 'DELIVERED',
    });

    const dbShipment = await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
    expect(dbShipment.canonicalStatus).toBe('DELIVERED');

    const events = await prisma.trackingEvent.findMany({
      where: { shipmentId: shipment.id },
      orderBy: { eventTimestamp: 'asc' },
    });
    expect(events).toHaveLength(3);
    expect(events.map((e) => e.canonicalStatus)).toEqual([
      'IN_TRANSIT',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]);
  });

  it('creates NdrCase and owner/admin Notifications on NDR_OPEN', async () => {
    const awb = `DTDC-NDR-${Date.now()}`;
    const orderNumber = `MCA-NDR-${Date.now()}`;
    const shipment = await createTestShipment({
      userId: vendorId,
      carrierId: dtdcCarrierId,
      awbNumber: awb,
      orderNumber,
      canonicalStatus: 'OUT_FOR_DELIVERY',
    });

    const res = await processTrackingEvents([
      {
        awbNumber: awb,
        canonicalStatus: 'NDR_OPEN',
        rawCarrierStatus: 'UNDELIVERED',
        location: 'Mumbai',
        remarks: 'Customer phone unreachable',
        eventTimestamp: '2026-01-13T12:00:00.000Z',
        source: 'WEBHOOK',
      },
    ]);

    expect(res[0].ndrTriggered).toBe(true);
    expect(res[0].finalStatus).toBe('NDR_OPEN');

    const ndr = await prisma.ndrCase.findFirstOrThrow({ where: { shipmentId: shipment.id } });
    expect(ndr.actionTaken).toBe('PENDING');
    expect(ndr.attemptCount).toBe(1);
    expect(ndr.reasonCode).toContain('Customer phone unreachable');

    const notifs = await prisma.notification.findMany({
      where: { referenceId: orderNumber, type: 'NDR_OPEN' },
    });
    expect(notifs).toHaveLength(2);
    expect(notifs.some((n) => n.userId === vendorId)).toBe(true);
    expect(notifs.some((n) => n.targetRole === 'SUPER_ADMIN')).toBe(true);
  });

  it('debits RTO freight excluding codFeeInr idempotently on RTO_RECEIVED_AT_HUB with allowNegative=true', async () => {
    // Delhivery preset rtoChargePct = 90.00%
    // customerPriceInr = 236.00, codFeeInr = 36.00 -> basis = 200.00 -> 90% = 180.00 INR
    const awb = `DELHIVERY-RTO-${Date.now()}`;
    const orderNumber = `MCA-RTO-${Date.now()}`;
    await createTestShipment({
      userId: zeroWalletUserId,
      carrierId: delhiveryCarrierId,
      awbNumber: awb,
      orderNumber,
      customerPriceInr: '236.00',
      codFeeInr: '36.00',
      canonicalStatus: 'RTO_IN_TRANSIT',
    });

    const res = await processTrackingEvents([
      {
        awbNumber: awb,
        canonicalStatus: 'RTO_RECEIVED_AT_HUB',
        rawCarrierStatus: 'RTO_RECEIVED_AT_HUB',
        location: 'Kota Hub, RJ',
        remarks: 'RTO received at Kota Hub',
        eventTimestamp: '2026-01-14T15:00:00.000Z',
        source: 'WEBHOOK',
      },
    ]);

    expect(res[0].finalStatus).toBe('RTO_RECEIVED_AT_HUB');
    expect(res[0].rtoDebitedInr).toBe('180.00');

    // Replay at a different timestamp shouldn't double-debit
    await processTrackingEvents([
      {
        awbNumber: awb,
        canonicalStatus: 'RTO_RECEIVED_AT_HUB',
        rawCarrierStatus: 'RTO_HUB_RECHECK',
        location: 'Kota Hub, RJ',
        eventTimestamp: '2026-01-14T16:00:00.000Z',
        source: 'WEBHOOK',
      },
    ]);

    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: zeroWalletUserId } });
    expect(wallet.balanceInr.toFixed(2)).toBe('-180.00');

    const ledgerRows = await prisma.walletLedger.findMany({ where: { walletId: wallet.id } });
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0].category).toBe('RTO_CHARGE');
    expect(ledgerRows[0].referenceId).toBe(orderNumber);
    expect(ledgerRows[0].amountInr.toFixed(2)).toBe('180.00');
  });
});
