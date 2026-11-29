import { promises as fs } from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { MockCarrierAdapter } from '../../carriers/adapters/mock.adapter';
import { CarrierRegistry } from '../../carriers/carrier.registry';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase, WALKIN_COUNTER_ACCOUNT } from '../../db/seedData';
import { createHubCounterBooking } from '../../services/hubCounter.service';
import { closeRedisConnections } from '../../queues/redis';
import { toPaise } from '../../services/wallet.service';
import { signAccessToken } from '../../utils/jwt';

const SENDER_KOTA = {
  name: 'Rakesh Walkin',
  phone: '9829011122',
  line1: '14 Talwandi Sector B',
  city: 'Kota',
  state: 'Rajasthan',
  pincode: '324005',
};

const RECEIVER_JAIPUR = {
  name: 'Suresh Jaipur',
  phone: '9828033344',
  line1: '22 C-Scheme',
  city: 'Jaipur',
  state: 'Rajasthan',
  pincode: '302001',
};

describe('Kota Hub Walk-In Counter Booking (POS) Pipeline', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];
  const createdManifestIds: string[] = [];
  const createdIdemKeys: string[] = [];
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  let adminToken = '';
  let staffToken = '';
  let staffUserId = '';
  let retailToken = '';
  let retailUserId = '';
  let vendorToken = '';
  let dtdcCarrierId = '';
  let walkInUserId = '';
  let portalShipmentId = '';
  let counterShipmentId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const pwHash = await bcrypt.hash('Test@1234', 4);

    const [adminLogin, staffLogin, walkInUser] = await Promise.all([
      request(app).post('/api/v1/auth/login').send({
        identifier: 'admin@mca-kota.in',
        password: 'Admin@123',
      }),
      request(app).post('/api/v1/auth/login').send({
        identifier: 'staff@mca-kota.in',
        password: 'Staff@123',
      }),
      prisma.user.findUniqueOrThrow({ where: { email: WALKIN_COUNTER_ACCOUNT.email } }),
    ]);
    adminToken = adminLogin.body.accessToken;
    staffToken = staffLogin.body.accessToken;
    staffUserId = staffLogin.body.user.id;
    walkInUserId = walkInUser.id;

    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });
    dtdcCarrierId = dtdc.id;

    const [retail, vendor] = await Promise.all([
      prisma.user.create({
        data: {
          role: 'RETAIL_CUSTOMER',
          name: `Counter RBAC Retail ${suffix}`,
          email: `cnt_ret_${suffix}@mca-kota.in`,
          phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
          passwordHash: pwHash,
          kycStatus: 'APPROVED',
        },
      }),
      prisma.user.create({
        data: {
          role: 'VENDOR',
          name: `Counter RBAC Vendor ${suffix}`,
          email: `cnt_ven_${suffix}@mca-kota.in`,
          phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
          passwordHash: pwHash,
          kycStatus: 'APPROVED',
        },
      }),
    ]);
    createdUserIds.push(retail.id, vendor.id);
    retailUserId = retail.id;
    retailToken = signAccessToken(retail.id, retail.role);
    vendorToken = signAccessToken(vendor.id, vendor.role);

    await prisma.wallet.create({
      data: { userId: retailUserId, balanceInr: '1000.00' },
    });

    const portalRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${retailToken}`)
      .set('Idempotency-Key', `portal-rbac-${suffix}`)
      .send({
        carrierCode: 'DTDC',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValueInr: 1200,
        weightKg: 1.0,
        shipmentType: 'PARCEL',
        origin: SENDER_KOTA,
        destination: RECEIVER_JAIPUR,
      });
    expect(portalRes.status).toBe(201);
    portalShipmentId = portalRes.body.shipment.id;
    createdShipmentIds.push(portalShipmentId);
  });

  afterAll(async () => {
    await closeRedisConnections();

    const counterShips = await prisma.shipment.findMany({
      where: {
        OR: [
          { id: { in: createdShipmentIds } },
          { userId: walkInUserId, idempotencyKey: { in: createdIdemKeys } },
        ],
      },
      select: { id: true, orderNumber: true, labelUrl: true },
    });

    const allShipIds = Array.from(new Set(counterShips.map((s) => s.id)));
    if (allShipIds.length > 0) {
      const invoices = await prisma.gstInvoice.findMany({
        where: { shipmentId: { in: allShipIds } },
        select: { pdfUrl: true },
      });

      for (const s of counterShips) {
        if (s.labelUrl) {
          await fs
            .rm(path.join(env.storageLocalPath, s.labelUrl), { force: true })
            .catch(() => undefined);
        }
      }
      for (const inv of invoices) {
        await fs
          .rm(path.join(env.storageLocalPath, inv.pdfUrl), { force: true })
          .catch(() => undefined);
      }

      await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: allShipIds } } });
      await prisma.manifestShipment.deleteMany({ where: { shipmentId: { in: allShipIds } } });
      await prisma.gstInvoice.deleteMany({ where: { shipmentId: { in: allShipIds } } });
      await prisma.auditLog.deleteMany({ where: { entityId: { in: allShipIds } } });
      await prisma.shipment.deleteMany({ where: { id: { in: allShipIds } } });
    }

    if (createdManifestIds.length > 0) {
      await prisma.hubManifest.deleteMany({ where: { id: { in: createdManifestIds } } });
    }

    const walkInWallet = await prisma.wallet.findUnique({ where: { userId: walkInUserId } });
    if (walkInWallet && (createdIdemKeys.length > 0 || allShipIds.length > 0)) {
      const keysToDelete = [
        ...createdIdemKeys.map((k) => `counter-in:${k}`),
        ...createdIdemKeys.map((k) => `booking:${walkInUserId}:${k}`),
        ...allShipIds.map((id) => `reversal:${id}`),
        ...allShipIds.map((id) => `counter-out:${id}`),
        ...allShipIds.map((id) => `counter-cancel-rev:${id}`),
        ...allShipIds.map((id) => `counter-cancel-out:${id}`),
      ];
      await prisma.walletLedger.deleteMany({
        where: { walletId: walkInWallet.id, idempotencyKey: { in: keysToDelete } },
      });
    }

    if (createdUserIds.length > 0) {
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

  it('rejects RETAIL_CUSTOMER and VENDOR with 403 on /hub/counter/* and enforces counter validations', async () => {
    for (const tok of [retailToken, vendorToken]) {
      const bookForbidden = await request(app)
        .post('/api/v1/hub/counter/book')
        .set('Authorization', `Bearer ${tok}`)
        .set('Idempotency-Key', `forb-${suffix}`)
        .send({});
      expect(bookForbidden.status).toBe(403);

      const listForbidden = await request(app)
        .get('/api/v1/hub/counter/bookings')
        .set('Authorization', `Bearer ${tok}`);
      expect(listForbidden.status).toBe(403);
    }

    // Missing Idempotency-Key -> 400
    const missingKey = await request(app)
      .post('/api/v1/hub/counter/book')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        carrierId: dtdcCarrierId,
        serviceType: 'SURFACE',
        shipmentType: 'PARCEL',
        actualWeightKg: 1.0,
        declaredValueInr: 1200,
        sender: SENDER_KOTA,
        receiver: RECEIVER_JAIPUR,
        counterPaymentMode: 'CASH',
      });
    expect(missingKey.status).toBe(400);

    // UPI without counterPaymentRef -> 400
    const missingRef = await request(app)
      .post('/api/v1/hub/counter/book')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', `noref-${suffix}`)
      .send({
        carrierId: dtdcCarrierId,
        serviceType: 'SURFACE',
        shipmentType: 'PARCEL',
        actualWeightKg: 1.0,
        declaredValueInr: 1200,
        sender: SENDER_KOTA,
        receiver: RECEIVER_JAIPUR,
        counterPaymentMode: 'UPI',
      });
    expect(missingRef.status).toBe(400);

    // Declared value > 50,000 without 12-digit e-Way Bill -> 400
    const missingEway = await request(app)
      .post('/api/v1/hub/counter/book')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', `noeway-${suffix}`)
      .send({
        carrierId: dtdcCarrierId,
        serviceType: 'SURFACE',
        shipmentType: 'PARCEL',
        actualWeightKg: 1.0,
        declaredValueInr: 55000,
        sender: SENDER_KOTA,
        receiver: RECEIVER_JAIPUR,
        counterPaymentMode: 'CASH',
      });
    expect(missingEway.status).toBe(400);
  });

  it('executes walk-in counter booking end-to-end with Retail pricing, pending handover, scoped PDF printing, zero walk-in balance, and admin filter', async () => {
    // Verify HUB_OPERATOR gets Retail tier rates on /rates/compare
    const rateRes = await request(app)
      .post('/api/v1/rates/compare')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        originPincode: '324005',
        destinationPincode: '302001',
        weightKg: 1.0,
        paymentMode: 'PREPAID',
        declaredValueInr: 1500,
        shipmentType: 'PARCEL',
      });
    expect(rateRes.status).toBe(200);
    expect(rateRes.body.pricingTier).toBe('RETAIL');
    const dtdcQuote = rateRes.body.options.find(
      (o: { carrierId: string; serviceType: string }) =>
        o.carrierId === dtdcCarrierId && o.serviceType === 'SURFACE',
    );
    expect(dtdcQuote).toBeDefined();

    const idemKey = `cnt-ok-${suffix}`;
    createdIdemKeys.push(idemKey);

    const payload = {
      carrierId: dtdcCarrierId,
      serviceType: 'SURFACE',
      shipmentType: 'PARCEL',
      actualWeightKg: 1.0,
      declaredValueInr: 1500,
      sender: SENDER_KOTA,
      receiver: RECEIVER_JAIPUR,
      counterPaymentMode: 'UPI',
      counterPaymentRef: `UPI-${suffix}`,
    };

    const bookRes = await request(app)
      .post('/api/v1/hub/counter/book')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', idemKey)
      .send(payload);
    expect(bookRes.status).toBe(201);
    expect(bookRes.body.idempotentReplay).toBe(false);

    const ship = bookRes.body.shipment;
    counterShipmentId = ship.id;
    createdShipmentIds.push(counterShipmentId);

    expect(ship.bookingChannel).toBe('HUB_COUNTER');
    expect(ship.bookedByStaffName).toBe('Kota Hub Operator');
    expect(ship.counterPaymentMode).toBe('UPI');
    expect(ship.counterPaymentRef).toBe(`UPI-${suffix}`);
    expect(ship.canonicalStatus).toBe('RECEIVED_AT_HUB');
    expect(toPaise(ship.customerPriceInr)).toBe(Math.round(dtdcQuote.finalPriceInr * 100));
    expect(bookRes.body.invoice).not.toBeNull();
    expect(bookRes.body.invoice.sacCode).toBe('996812');

    // Idempotent replay -> 200 without duplicate booking
    const replayRes = await request(app)
      .post('/api/v1/hub/counter/book')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', idemKey)
      .send(payload);
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.idempotentReplay).toBe(true);
    expect(replayRes.body.shipment.id).toBe(counterShipmentId);

    // Lands immediately in pending-handover for Manifests
    const pendingRes = await request(app)
      .get('/api/v1/hub/pending-handover')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(pendingRes.status).toBe(200);
    const dtdcGroup = pendingRes.body.groups.find(
      (g: { carrierId: string }) => g.carrierId === dtdcCarrierId,
    );
    expect(dtdcGroup).toBeDefined();
    expect(dtdcGroup.shipments.map((s: { id: string }) => s.id)).toContain(counterShipmentId);

    // Scoped Desk Printing RBAC: HUB_OPERATOR can print 4x6 labels for ANY non-cancelled shipment (counter or portal),
    // but GST invoice remains restricted to HUB_COUNTER bookings only (403 on regular PORTAL invoice)
    const [okLabel, okInv, okPortalLabel, denyInv] = await Promise.all([
      request(app)
        .get(`/api/v1/shipments/${counterShipmentId}/label`)
        .set('Authorization', `Bearer ${staffToken}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        }),
      request(app)
        .get(`/api/v1/shipments/${counterShipmentId}/invoice`)
        .set('Authorization', `Bearer ${staffToken}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        }),
      request(app)
        .get(`/api/v1/shipments/${portalShipmentId}/label`)
        .set('Authorization', `Bearer ${staffToken}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        }),
      request(app)
        .get(`/api/v1/shipments/${portalShipmentId}/invoice`)
        .set('Authorization', `Bearer ${staffToken}`),
    ]);
    expect(okLabel.status).toBe(200);
    expect((okLabel.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(okInv.status).toBe(200);
    expect((okInv.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(okPortalLabel.status).toBe(200);
    expect((okPortalLabel.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(denyInv.status).toBe(403);

    // Walk-in wallet remains at ₹0.00 with balanced ledger rows
    const walkInWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: walkInUserId } });
    expect(toPaise(walkInWallet.balanceInr)).toBe(0);
    const ledgerEntries = await prisma.walletLedger.findMany({
      where: {
        walletId: walkInWallet.id,
        idempotencyKey: { in: [`counter-in:${idemKey}`, `booking:${walkInUserId}:${idemKey}`] },
      },
    });
    expect(ledgerEntries.map((e) => e.category).sort()).toEqual([
      'COUNTER_COLLECTION',
      'SHIPMENT_BOOKING',
    ]);

    // Shift drawer bookings endpoint includes booking and summary totals
    const shiftRes = await request(app)
      .get(`/api/v1/hub/counter/bookings?window=today&search=${encodeURIComponent(ship.orderNumber)}`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(shiftRes.status).toBe(200);
    expect(shiftRes.body.bookings).toHaveLength(1);
    expect(shiftRes.body.summary.totalCount).toBe(1);
    expect(shiftRes.body.summary.upiTotalInr).toBe(ship.customerPriceInr);
    expect(shiftRes.body.summary.cashTotalInr).toBe('0.00');

    // Admin Shipments filter by bookingChannel=HUB_COUNTER includes counterShipmentId and excludes portalShipmentId
    const admRes = await request(app)
      .get(`/api/v1/admin/shipments?bookingChannel=HUB_COUNTER&search=${encodeURIComponent(ship.orderNumber)}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admRes.status).toBe(200);
    expect(admRes.body.shipments).toHaveLength(1);
    expect(admRes.body.shipments[0].id).toBe(counterShipmentId);
    expect(admRes.body.shipments[0].bookedByStaffName).toBe('Kota Hub Operator');
  });

  it('compensates atomically (CANCELLED + BOOKING_REVERSAL + COUNTER_REFUND) when carrier adapter fails', async () => {
    const failingRegistry = new CarrierRegistry();
    const baseAdapter = new MockCarrierAdapter({
      carrierCode: 'DTDC',
      segment: 'PARCEL',
      rules: { volumetricDivisor: 5000, minWeightKg: 0.5, weightSlabKg: 0.5, segment: 'PARCEL' },
    });
    const failingAdapter = Object.create(baseAdapter) as MockCarrierAdapter;
    failingAdapter.createShipment = async () => {
      throw new Error('DTDC counter mock upstream timeout');
    };
    failingRegistry.register(failingAdapter);

    const failKey = `cnt-fail-${suffix}`;
    createdIdemKeys.push(failKey);

    await expect(
      createHubCounterBooking(
        { userId: staffUserId, role: 'HUB_OPERATOR' },
        failKey,
        {
          carrierId: dtdcCarrierId,
          serviceType: 'SURFACE',
          shipmentType: 'PARCEL',
          actualWeightKg: 1.0,
          declaredValueInr: 1000,
          sender: SENDER_KOTA,
          receiver: RECEIVER_JAIPUR,
          counterPaymentMode: 'CASH',
        },
        { registry: failingRegistry },
      ),
    ).rejects.toThrow(/Carrier booking failed/i);

    const cancelled = await prisma.shipment.findUniqueOrThrow({
      where: { userId_idempotencyKey: { userId: walkInUserId, idempotencyKey: failKey } },
    });
    createdShipmentIds.push(cancelled.id);
    expect(cancelled.canonicalStatus).toBe('CANCELLED');

    const walkInWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: walkInUserId } });
    expect(toPaise(walkInWallet.balanceInr)).toBe(0);

    const reversalRows = await prisma.walletLedger.findMany({
      where: {
        walletId: walkInWallet.id,
        idempotencyKey: { in: [`reversal:${cancelled.id}`, `counter-out:${cancelled.id}`] },
      },
    });
    expect(reversalRows.map((r) => r.category).sort()).toEqual([
      'BOOKING_REVERSAL',
      'COUNTER_REFUND',
    ]);
  });

  it('cancels unmanifested walk-in booking atomically, updates shift totals, rejects manifested/cancelled/portal, and blocks HUB_OPERATOR from /wallet & POST /shipments', async () => {
    // 1. Backend RBAC: HUB_OPERATOR receives 403 on personal wallet & portal shipment booking
    const [walletRes, ledgerRes, topupRes, portalBookRes] = await Promise.all([
      request(app).get('/api/v1/wallet').set('Authorization', `Bearer ${staffToken}`),
      request(app).get('/api/v1/wallet/ledger').set('Authorization', `Bearer ${staffToken}`),
      request(app)
        .post('/api/v1/wallet/topup')
        .set('Authorization', `Bearer ${staffToken}`)
        .set('Idempotency-Key', `staff-topup-${suffix}`)
        .send({ amountInr: 500, gatewayOrderId: 'o', gatewayPaymentId: 'p', gatewaySignature: 's' }),
      request(app)
        .post('/api/v1/shipments')
        .set('Authorization', `Bearer ${staffToken}`)
        .set('Idempotency-Key', `staff-book-${suffix}`)
        .send({}),
    ]);
    expect(walletRes.status).toBe(403);
    expect(ledgerRes.status).toBe(403);
    expect(topupRes.status).toBe(403);
    expect(portalBookRes.status).toBe(403);

    // 2. Book a second counter shipment to test cancellation + shift drawer totals
    const cancelKey = `cnt-can-${suffix}`;
    createdIdemKeys.push(cancelKey);
    const bookForCancel = await request(app)
      .post('/api/v1/hub/counter/book')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', cancelKey)
      .send({
        carrierId: dtdcCarrierId,
        serviceType: 'SURFACE',
        shipmentType: 'PARCEL',
        actualWeightKg: 1.0,
        declaredValueInr: 1200,
        sender: SENDER_KOTA,
        receiver: RECEIVER_JAIPUR,
        counterPaymentMode: 'UPI',
        counterPaymentRef: `UPI-CAN-${suffix}`,
      });
    expect(bookForCancel.status).toBe(201);
    const targetShip = bookForCancel.body.shipment;
    createdShipmentIds.push(targetShip.id);

    // Cancel unmanifested RECEIVED_AT_HUB counter booking
    const cancelRes = await request(app)
      .post(`/api/v1/hub/counter/bookings/${targetShip.id}/cancel`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ reason: 'Customer withdrew parcel at counter' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.shipment.canonicalStatus).toBe('CANCELLED');
    expect(cancelRes.body.refundedInr).toBe(targetShip.customerPriceInr);

    // Balanced ledger reversals keep walk-in wallet at exact ₹0.00
    const walkInWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: walkInUserId } });
    expect(toPaise(walkInWallet.balanceInr)).toBe(0);
    const cancelLedger = await prisma.walletLedger.findMany({
      where: {
        walletId: walkInWallet.id,
        idempotencyKey: {
          in: [`counter-cancel-rev:${targetShip.id}`, `counter-cancel-out:${targetShip.id}`],
        },
      },
    });
    expect(cancelLedger.map((r) => r.category).sort()).toEqual([
      'BOOKING_REVERSAL',
      'COUNTER_REFUND',
    ]);

    // Shift drawer excludes cancelled booking from active collection and increments cancelledCount/refundedTotalInr
    const shiftAfter = await request(app)
      .get(`/api/v1/hub/counter/bookings?window=today&search=${encodeURIComponent(targetShip.orderNumber)}`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(shiftAfter.status).toBe(200);
    expect(shiftAfter.body.summary.totalCount).toBe(0);
    expect(shiftAfter.body.summary.totalCollectedInr).toBe('0.00');
    expect(shiftAfter.body.summary.upiTotalInr).toBe('0.00');
    expect(shiftAfter.body.summary.cancelledCount).toBe(1);
    expect(shiftAfter.body.summary.refundedTotalInr).toBe(targetShip.customerPriceInr);

    // Public /track reflects CANCELLED status immediately (cache invalidated)
    const trackAfter = await request(app).get(`/api/v1/track/${targetShip.awbNumber}`);
    expect(trackAfter.status).toBe(200);
    expect(trackAfter.body.canonicalStatus).toBe('CANCELLED');

    // Reject cancelling already-cancelled (409) & non-HUB_COUNTER portal shipment (400)
    const doubleCancel = await request(app)
      .post(`/api/v1/hub/counter/bookings/${targetShip.id}/cancel`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ reason: 'Retry cancel' });
    expect(doubleCancel.status).toBe(409);

    const portalCancel = await request(app)
      .post(`/api/v1/hub/counter/bookings/${portalShipmentId}/cancel`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ reason: 'Not a counter parcel' });
    expect(portalCancel.status).toBe(400);

    // Reject cancelling an already-manifested counter shipment (409)
    const manifestRes = await request(app)
      .post('/api/v1/hub/manifests')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ carrierId: dtdcCarrierId, shipmentIds: [counterShipmentId] });
    expect(manifestRes.status).toBe(201);
    createdManifestIds.push(manifestRes.body.manifest.id);

    const manifestedCancel = await request(app)
      .post(`/api/v1/hub/counter/bookings/${counterShipmentId}/cancel`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ reason: 'Too late already manifested' });
    expect(manifestedCancel.status).toBe(409);
  });
});
