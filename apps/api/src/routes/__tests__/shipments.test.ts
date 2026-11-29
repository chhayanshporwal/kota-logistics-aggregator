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
import { initiatePaymentOrder } from '../../services/paymentGateway.stub';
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

describe('Shipments: Booking, e-Way Bill, 4x6 PDF Label & Cancellation', () => {
  const createdUserIds: string[] = [];
  const createdLabelPaths: string[] = [];

  let vendorUserId = '';
  let vendorToken = '';
  let unverifiedVendorToken = '';
  let retailUserId = '';
  let retailToken = '';
  let otherRetailToken = '';
  let staffToken = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const pwHash = await bcrypt.hash('Test@1234', 4);

    const staffLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'staff@mca-kota.in',
      password: 'Staff@123',
    });
    staffToken = staffLogin.body.accessToken;

    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const approvedVendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Approved Vendor ${suffix}`,
        email: `ship_vendor_${suffix}@mca-kota.in`,
        phone: `96${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(approvedVendor.id);
    vendorUserId = approvedVendor.id;
    vendorToken = signAccessToken(approvedVendor.id, approvedVendor.role);
    await prisma.wallet.create({
      data: { userId: approvedVendor.id, balanceInr: '5000.00' },
    });

    const unverifiedVendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Unverified Vendor ${suffix}`,
        email: `ship_unv_${suffix}@mca-kota.in`,
        phone: `95${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'UNVERIFIED',
      },
    });
    createdUserIds.push(unverifiedVendor.id);
    unverifiedVendorToken = signAccessToken(unverifiedVendor.id, unverifiedVendor.role);
    await prisma.wallet.create({
      data: { userId: unverifiedVendor.id, balanceInr: '2000.00' },
    });

    const retailUser = await prisma.user.create({
      data: {
        role: 'RETAIL_CUSTOMER',
        name: `Retail User ${suffix}`,
        email: `ship_retail_${suffix}@mca-kota.in`,
        phone: `94${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'UNVERIFIED',
      },
    });
    createdUserIds.push(retailUser.id);
    retailUserId = retailUser.id;
    retailToken = signAccessToken(retailUser.id, retailUser.role);
    await prisma.wallet.create({
      data: { userId: retailUser.id, balanceInr: '0.00' },
    });

    const otherRetail = await prisma.user.create({
      data: {
        role: 'RETAIL_CUSTOMER',
        name: `Other Retail ${suffix}`,
        email: `ship_other_${suffix}@mca-kota.in`,
        phone: `93${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'UNVERIFIED',
      },
    });
    createdUserIds.push(otherRetail.id);
    otherRetailToken = signAccessToken(otherRetail.id, otherRetail.role);
    await prisma.wallet.create({
      data: { userId: otherRetail.id, balanceInr: '500.00' },
    });
  });

  afterAll(async () => {
    for (const labelKey of createdLabelPaths) {
      const fullPath = path.join(env.storageLocalPath, labelKey);
      await fs.rm(fullPath, { force: true }).catch(() => undefined);
    }

    if (createdUserIds.length > 0) {
      const shipments = await prisma.shipment.findMany({
        where: { userId: { in: createdUserIds } },
        select: { id: true, labelUrl: true },
      });
      for (const s of shipments) {
        if (s.labelUrl) {
          await fs.rm(path.join(env.storageLocalPath, s.labelUrl), { force: true }).catch(() => undefined);
        }
      }
      const shipmentIds = shipments.map((s) => s.id);
      if (shipmentIds.length > 0) {
        const invoices = await prisma.gstInvoice.findMany({
          where: { shipmentId: { in: shipmentIds } },
          select: { pdfUrl: true },
        });
        for (const inv of invoices) {
          await fs.rm(path.join(env.storageLocalPath, inv.pdfUrl), { force: true }).catch(() => undefined);
        }
        await prisma.gstInvoice.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
      }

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

  it('requires Idempotency-Key and replays duplicate bookings without a second debit or AWB', async () => {
    const payload = {
      carrierCode: 'DTDC',
      serviceType: 'SURFACE',
      fulfillmentMode: 'PICKUP',
      paymentMode: 'PREPAID',
      declaredValueInr: 1500,
      weightKg: 1.0,
      shipmentType: 'PARCEL',
      origin: ORIGIN_KOTA,
      destination: DEST_MUMBAI,
    };

    const missingKeyRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .send(payload);
    expect(missingKeyRes.status).toBe(400);

    const first = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', 'book-replay-1')
      .send(payload);

    expect(first.status).toBe(201);
    expect(first.body.idempotentReplay).toBe(false);
    expect(first.body.shipment.canonicalStatus).toBe('LABEL_GENERATED');
    expect(first.body.shipment.awbNumber).toMatch(/^DTDC-/);
    expect(first.body.shipment.labelUrl).toBe(`/api/v1/shipments/${first.body.shipment.id}/label`);
    createdLabelPaths.push(`labels/${first.body.shipment.awbNumber}.pdf`);

    const balanceAfterFirst = first.body.wallet.balanceInr;
    expect(Number(balanceAfterFirst)).toBeLessThan(5000);

    // Duplicate Idempotency-Key replay
    const replay = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', 'book-replay-1')
      .send(payload);

    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.shipment.id).toBe(first.body.shipment.id);
    expect(replay.body.shipment.awbNumber).toBe(first.body.shipment.awbNumber);
    expect(replay.body.wallet.balanceInr).toBe(balanceAfterFirst);

    // Reusing same Idempotency-Key for a different carrier -> 409 Conflict
    const conflict = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', 'book-replay-1')
      .send({ ...payload, carrierCode: 'BLUEDART' });
    expect(conflict.status).toBe(409);
  });

  it('enforces mandatory 12-digit e-Way Bill when declaredValueInr > 50,000', async () => {
    const highValueBase = {
      carrierCode: 'DTDC',
      serviceType: 'AIR',
      fulfillmentMode: 'HUB_DROP',
      paymentMode: 'PREPAID',
      declaredValueInr: 65000,
      weightKg: 2.0,
      shipmentType: 'PARCEL',
      origin: ORIGIN_KOTA,
      destination: DEST_MUMBAI,
    };

    const missingEwb = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', 'ewb-missing')
      .send(highValueBase);
    expect(missingEwb.status).toBe(400);
    expect(missingEwb.body.code).toBe('EWAY_BILL_REQUIRED');

    const badEwb = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', 'ewb-invalid')
      .send({ ...highValueBase, ewayBillNo: '12345' });
    expect(badEwb.status).toBe(400);

    const validEwb = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', 'ewb-valid-hubdrop')
      .send({ ...highValueBase, ewayBillNo: '123456789012' });
    expect(validEwb.status).toBe(201);
    expect(validEwb.body.shipment.ewayBillNo).toBe('123456789012');
    expect(validEwb.body.shipment.fulfillmentMode).toBe('HUB_DROP');
    createdLabelPaths.push(`labels/${validEwb.body.shipment.awbNumber}.pdf`);
  });

  it('enforces COD KYC guard (403 for retail and unverified vendor, 201 for approved vendor)', async () => {
    const codPayload = {
      carrierCode: 'DELHIVERY',
      serviceType: 'SURFACE',
      fulfillmentMode: 'PICKUP',
      paymentMode: 'COD',
      codAmountInr: 1200,
      declaredValueInr: 1200,
      weightKg: 0.5,
      shipmentType: 'PARCEL',
      origin: ORIGIN_KOTA,
      destination: DEST_MUMBAI,
    };

    const retailCod = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${retailToken}`)
      .set('Idempotency-Key', 'cod-retail-deny')
      .send(codPayload);
    expect(retailCod.status).toBe(403);

    const unverifiedCod = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${unverifiedVendorToken}`)
      .set('Idempotency-Key', 'cod-unverified-deny')
      .send(codPayload);
    expect(unverifiedCod.status).toBe(403);

    const approvedCod = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', 'cod-approved-allow')
      .send(codPayload);
    expect(approvedCod.status).toBe(201);
    expect(approvedCod.body.shipment.paymentMode).toBe('COD');
    expect(approvedCod.body.shipment.codAmount).toBe('1200.00');
    createdLabelPaths.push(`labels/${approvedCod.body.shipment.awbNumber}.pdf`);
  });

  it('supports retail pay-per-order gateway stub (atomic PAYMENT_GATEWAY credit + SHIPMENT_BOOKING debit)', async () => {
    const compareRes = await request(app)
      .post('/api/v1/rates/compare')
      .set('Authorization', `Bearer ${retailToken}`)
      .send({
        originPincode: '324005',
        destinationPincode: '400001',
        weightKg: 1.0,
        paymentMode: 'PREPAID',
        declaredValueInr: 1000,
        shipmentType: 'PARCEL',
      });
    expect(compareRes.status).toBe(200);
    const dtdcQuote = compareRes.body.options.find(
      (o: { carrierCode: string; serviceType: string }) =>
        o.carrierCode === 'DTDC' && o.serviceType === 'SURFACE',
    );
    expect(dtdcQuote).toBeDefined();

    const order = initiatePaymentOrder({
      userId: retailUserId,
      amountInr: dtdcQuote.finalPriceInr,
      purpose: 'SHIPMENT_BOOKING',
    });

    const bookRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${retailToken}`)
      .set('Idempotency-Key', 'retail-pg-checkout-1')
      .send({
        carrierCode: 'DTDC',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValueInr: 1000,
        weightKg: 1.0,
        shipmentType: 'PARCEL',
        origin: ORIGIN_KOTA,
        destination: DEST_MUMBAI,
        paymentConfirmation: {
          gatewayOrderId: order.gatewayOrderId,
          gatewayPaymentId: order.stubConfirmation!.gatewayPaymentId,
          gatewaySignature: order.stubConfirmation!.gatewaySignature,
        },
      });

    expect(bookRes.status).toBe(201);
    expect(bookRes.body.shipment.customerPriceInr).toBe(dtdcQuote.finalPriceInr.toFixed(2));
    // Wallet started at 0.00, credited & debited exact finalPriceInr -> stays 0.00
    expect(bookRes.body.wallet.balanceInr).toBe('0.00');
    createdLabelPaths.push(`labels/${bookRes.body.shipment.awbNumber}.pdf`);

    // Verify 4x6 PDF label endpoint and ownership RBAC
    const labelRes = await request(app)
      .get(`/api/v1/shipments/${bookRes.body.shipment.id}/label`)
      .set('Authorization', `Bearer ${retailToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    expect(labelRes.status).toBe(200);
    expect(labelRes.headers['content-type']).toContain('application/pdf');
    const pdfBuf = labelRes.body as Buffer;
    expect(pdfBuf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    // 4x6 inch page dimensions in PDF points: 288 x 432
    expect(pdfBuf.toString('latin1')).toContain('[0 0 288 432]');

    // Other user cannot view or download label (403); Hub staff can (200)
    const forbiddenLabel = await request(app)
      .get(`/api/v1/shipments/${bookRes.body.shipment.id}/label`)
      .set('Authorization', `Bearer ${otherRetailToken}`);
    expect(forbiddenLabel.status).toBe(403);

    const staffDetail = await request(app)
      .get(`/api/v1/shipments/${bookRes.body.shipment.id}`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(staffDetail.status).toBe(200);
    expect(staffDetail.body.shipment.trackingEvents.length).toBeGreaterThanOrEqual(2);
  });

  it('reverses wallet debit and marks Shipment CANCELLED in one transaction when carrier adapter fails', async () => {
    const beforeWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorUserId } });

    const failingRegistry = new CarrierRegistry();
    const baseAdapter = new MockCarrierAdapter({
      carrierCode: 'DTDC',
      segment: 'PARCEL',
      rules: { volumetricDivisor: 5000, minWeightKg: 0.5, weightSlabKg: 0.5 },
    });
    const failingAdapter: ICarrierAdapter = {
      carrierCode: 'DTDC',
      checkServiceability: (o, d, m) => baseAdapter.checkServiceability(o, d, m),
      getRates: (r) => baseAdapter.getRates(r),
      createShipment: async () => {
        throw new Error('Upstream DTDC AWB service unavailable');
      },
      cancelShipment: (a) => baseAdapter.cancelShipment(a),
      schedulePickup: (m, a) => baseAdapter.schedulePickup(m, a),
      trackShipment: (a) => baseAdapter.trackShipment(a),
      createReversePickup: (p) => baseAdapter.createReversePickup(p),
      parseWebhook: (h, b) => baseAdapter.parseWebhook(h, b),
    };
    failingRegistry.register(failingAdapter);

    await expect(
      createShipmentBooking(
        { userId: vendorUserId, role: 'VENDOR' },
        'carrier-fail-compensate-1',
        {
          carrierCode: 'DTDC',
          serviceType: 'SURFACE',
          fulfillmentMode: 'PICKUP',
          paymentMode: 'PREPAID',
          declaredValueInr: 1000,
          weightKg: 1.0,
          shipmentType: 'PARCEL',
          origin: ORIGIN_KOTA,
          destination: DEST_MUMBAI,
        },
        { registry: failingRegistry },
      ),
    ).rejects.toMatchObject({ statusCode: 502, code: 'CARRIER_BOOKING_FAILED' });

    const afterWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorUserId } });
    expect(afterWallet.balanceInr.toFixed(2)).toBe(beforeWallet.balanceInr.toFixed(2));

    const failedShipment = await prisma.shipment.findUniqueOrThrow({
      where: {
        userId_idempotencyKey: {
          userId: vendorUserId,
          idempotencyKey: 'carrier-fail-compensate-1',
        },
      },
    });
    expect(failedShipment.canonicalStatus).toBe('CANCELLED');

    // Subsequent cancel attempt must return 409 (no double refund!)
    const cancelRetry = await request(app)
      .post(`/api/v1/shipments/${failedShipment.id}/cancel`)
      .set('Authorization', `Bearer ${vendorToken}`);
    expect(cancelRetry.status).toBe(409);
  });

  it('cancels pre-pickup shipments idempotently without concurrent double-refunds and rejects RECEIVED_AT_HUB', async () => {
    const bookRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', 'cancel-race-test-1')
      .send({
        carrierCode: 'BLUEDART',
        serviceType: 'SURFACE',
        fulfillmentMode: 'PICKUP',
        paymentMode: 'PREPAID',
        declaredValueInr: 2000,
        weightKg: 1.0,
        shipmentType: 'PARCEL',
        origin: ORIGIN_KOTA,
        destination: DEST_MUMBAI,
      });
    expect(bookRes.status).toBe(201);
    const shipmentId = bookRes.body.shipment.id as string;
    const chargedPrice = Number(bookRes.body.shipment.customerPriceInr);
    const balanceBeforeCancel = Number(bookRes.body.wallet.balanceInr);
    createdLabelPaths.push(`labels/${bookRes.body.shipment.awbNumber}.pdf`);

    // Fire 5 concurrent cancel requests against the same shipment
    const cancelCalls = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post(`/api/v1/shipments/${shipmentId}/cancel`)
          .set('Authorization', `Bearer ${vendorToken}`),
      ),
    );

    const successes = cancelCalls.filter((r) => r.status === 200);
    const conflicts = cancelCalls.filter((r) => r.status === 409);
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(4);
    expect(successes[0].body.shipment.canonicalStatus).toBe('CANCELLED');
    expect(Number(successes[0].body.refundedInr)).toBe(chargedPrice);
    expect(Number(successes[0].body.wallet.balanceInr)).toBeCloseTo(
      balanceBeforeCancel + chargedPrice,
      2,
    );

    // Non-cancellable RECEIVED_AT_HUB shipment -> 409
    const hubShipmentBook = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', 'cancel-hub-received-deny')
      .send({
        carrierCode: 'DTDC',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValueInr: 900,
        weightKg: 0.5,
        shipmentType: 'PARCEL',
        origin: ORIGIN_KOTA,
        destination: DEST_MUMBAI,
      });
    expect(hubShipmentBook.status).toBe(201);
    createdLabelPaths.push(`labels/${hubShipmentBook.body.shipment.awbNumber}.pdf`);

    await prisma.shipment.update({
      where: { id: hubShipmentBook.body.shipment.id },
      data: { canonicalStatus: 'RECEIVED_AT_HUB' },
    });

    const denyHubCancel = await request(app)
      .post(`/api/v1/shipments/${hubShipmentBook.body.shipment.id}/cancel`)
      .set('Authorization', `Bearer ${vendorToken}`);
    expect(denyHubCancel.status).toBe(409);

    // List endpoint scopes retail/vendor to own shipments
    const vendorList = await request(app)
      .get('/api/v1/shipments?limit=50')
      .set('Authorization', `Bearer ${vendorToken}`);
    expect(vendorList.status).toBe(200);
    expect(vendorList.body.shipments.every((s: { userId: string }) => s.userId === vendorUserId)).toBe(
      true,
    );

    const retailList = await request(app)
      .get('/api/v1/shipments?limit=50')
      .set('Authorization', `Bearer ${retailToken}`);
    expect(retailList.status).toBe(200);
    expect(retailList.body.shipments.every((s: { userId: string }) => s.userId === retailUserId)).toBe(
      true,
    );
  });

  it('rejects booking with 400 and missingCapabilities without debiting wallet when carrier lacks selected capability', async () => {
    const beforeWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorUserId } });

    const res = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', `cap-reject-${Date.now()}`)
      .send({
        carrierCode: 'PROFESSIONAL',
        serviceType: 'SURFACE',
        fulfillmentMode: 'PICKUP',
        paymentMode: 'PREPAID',
        declaredValueInr: 2000,
        weightKg: 1.0,
        shipmentType: 'PARCEL',
        isFragile: true,
        isCritical: true,
        insuranceOpted: true,
        origin: ORIGIN_KOTA,
        destination: DEST_MUMBAI,
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('CARRIER_CAPABILITY_UNSUPPORTED');
    expect(Array.isArray(res.body.missingCapabilities)).toBe(true);
    expect(res.body.missingCapabilities.length).toBeGreaterThanOrEqual(2);

    const afterWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorUserId } });
    expect(afterWallet.balanceInr.toFixed(2)).toBe(beforeWallet.balanceInr.toFixed(2));
  });
});
