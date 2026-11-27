import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { encrypt } from '../../utils/crypto';
import { signAccessToken } from '../../utils/jwt';

const ORIGIN_KOTA = {
  name: 'Kota Vendor',
  phone: '9829012345',
  line1: 'Shop 12, Vigyan Nagar',
  city: 'Kota',
  state: 'Rajasthan',
  pincode: '324005',
};

const DEST_JAIPUR = {
  name: 'Jaipur Buyer',
  phone: '9828012345',
  line1: 'MI Road',
  city: 'Jaipur',
  state: 'Rajasthan',
  pincode: '302001',
};

describe('COD Remittance Reconciliation & Payouts (FR-FIN-02)', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];

  let adminToken = '';
  let vendor1Id = '';
  let vendor1Token = '';
  let vendor2Id = '';
  let vendor2Token = '';
  let dtdcCarrierId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const pwHash = await bcrypt.hash('Test@1234', 4);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'admin@mca-kota.in',
      password: 'Admin@123',
    });
    adminToken = adminLogin.body.accessToken;

    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });
    dtdcCarrierId = dtdc.id;

    // Vendor 1: negative wallet balance (-200.00) AND unsettled hold (150.00), formula-like businessName to verify CSV sanitization
    const v1 = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Remit Vendor 1 ${suffix}`,
        email: `remit_v1_${suffix}@mca-kota.in`,
        phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(v1.id);
    vendor1Id = v1.id;
    vendor1Token = signAccessToken(v1.id, v1.role);
    await prisma.wallet.create({
      data: {
        userId: v1.id,
        balanceInr: '-200.00',
        holdAmountInr: '150.00',
        creditLimitInr: '5000.00',
      },
    });
    await prisma.vendorProfile.create({
      data: {
        userId: v1.id,
        businessName: '=CMD("evil") Traders',
        gstin: '08AABCU9603R1ZM',
        pan: 'AABCU9603R',
        bankAccountEnc: encrypt('91827364556677', env.encryptionKey),
        ifsc: 'HDFC0004321',
        pickupAddressJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
      },
    });

    // Vendor 2: positive wallet balance (300.00)
    const v2 = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Remit Vendor 2 ${suffix}`,
        email: `remit_v2_${suffix}@mca-kota.in`,
        phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(v2.id);
    vendor2Id = v2.id;
    vendor2Token = signAccessToken(v2.id, v2.role);
    await prisma.wallet.create({
      data: {
        userId: v2.id,
        balanceInr: '300.00',
        holdAmountInr: '0.00',
        creditLimitInr: '1000.00',
      },
    });
    await prisma.vendorProfile.create({
      data: {
        userId: v2.id,
        businessName: 'Jaipur Crafts',
        pan: 'AABCU9603K',
        bankAccountEnc: encrypt('554433221100', env.encryptionKey),
        ifsc: 'ICIC0009988',
        pickupAddressJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
      },
    });
  });

  afterAll(async () => {
    if (createdShipmentIds.length > 0) {
      await prisma.shipment.updateMany({
        where: { id: { in: createdShipmentIds } },
        data: { codRemittanceId: null },
      });
      await prisma.shipment.deleteMany({ where: { id: { in: createdShipmentIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.notification.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.codRemittance.deleteMany({ where: { vendorId: { in: createdUserIds } } });
      await prisma.vendorProfile.deleteMany({ where: { userId: { in: createdUserIds } } });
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

  it('imports carrier COD settlement CSV, flags unmatched AWBs and amount variances', async () => {
    const awbMatch = `DTDC-REM-OK-${Date.now()}`;
    const awbVariance = `DTDC-REM-VAR-${Date.now()}`;

    const [s1, s2] = await Promise.all([
      prisma.shipment.create({
        data: {
          orderNumber: `MCA-REM-1-${Date.now()}`,
          userId: vendor1Id,
          carrierId: dtdcCarrierId,
          awbNumber: awbMatch,
          direction: 'FORWARD',
          serviceType: 'SURFACE',
          fulfillmentMode: 'HUB_DROP',
          paymentMode: 'COD',
          codAmount: '1000.00',
          declaredValue: '1000.00',
          originJson: ORIGIN_KOTA,
          destJson: DEST_JAIPUR,
          declaredWeightKg: '1.000',
          chargeableWeightKg: '1.000',
          carrierCostInr: '60.00',
          customerPriceInr: '90.00',
          gstInr: '13.73',
          canonicalStatus: 'DELIVERED',
        },
      }),
      prisma.shipment.create({
        data: {
          orderNumber: `MCA-REM-2-${Date.now()}`,
          userId: vendor1Id,
          carrierId: dtdcCarrierId,
          awbNumber: awbVariance,
          direction: 'FORWARD',
          serviceType: 'SURFACE',
          fulfillmentMode: 'HUB_DROP',
          paymentMode: 'COD',
          codAmount: '500.00',
          declaredValue: '500.00',
          originJson: ORIGIN_KOTA,
          destJson: DEST_JAIPUR,
          declaredWeightKg: '1.000',
          chargeableWeightKg: '1.000',
          carrierCostInr: '60.00',
          customerPriceInr: '90.00',
          gstInr: '13.73',
          canonicalStatus: 'DELIVERED',
        },
      }),
    ]);
    createdShipmentIds.push(s1.id, s2.id);

    const csv = [
      'awbNumber,settledAmountInr,settlementRef,settledAt',
      `${awbMatch},1000.00,DTDC-SET-01,2026-11-27T10:00:00.000Z`,
      `${awbVariance},480.00,DTDC-SET-01,2026-11-27T10:00:00.000Z`,
      'UNKNOWN-AWB-999,250.00,DTDC-SET-01,2026-11-27T10:00:00.000Z',
    ].join('\n');

    const res = await request(app)
      .post('/api/v1/admin/remittances/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', Buffer.from(csv, 'utf8'), 'settlement.csv');

    expect(res.status).toBe(200);
    expect(res.body.matchedCount).toBe(2);
    expect(res.body.unmatchedAwbs).toEqual(['UNKNOWN-AWB-999']);
    expect(res.body.variances).toEqual([
      {
        awbNumber: awbVariance,
        expectedCodInr: '500.00',
        settledInr: '480.00',
        diffInr: '-20.00',
      },
    ]);
  });

  it('excludes unsettled holdAmountInr from dues, prevents concurrent double-remit, and clears negative balance on BANK_NEFT', async () => {
    // Preview should show Vendor 1 with 1500.00 total COD, 200.00 settled negative dues (NOT 150.00 hold!), 1300.00 net payable
    const previewRes = await request(app)
      .get('/api/v1/admin/remittances/preview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(previewRes.status).toBe(200);
    const v1Preview = (
      previewRes.body.previews as Array<{
        vendorId: string;
        totalCodInr: string;
        pendingDuesInr: string;
        netPayableInr: string;
        maskedBankAccount: string | null;
        ifscCode: string | null;
      }>
    ).find((p) => p.vendorId === vendor1Id);

    expect(v1Preview).toBeDefined();
    expect(v1Preview!.totalCodInr).toBe('1500.00');
    expect(v1Preview!.pendingDuesInr).toBe('200.00');
    expect(v1Preview!.netPayableInr).toBe('1300.00');
    expect(v1Preview!.maskedBankAccount).toBe('XXXX6677');
    expect(v1Preview!.ifscCode).toBe('HDFC0004321');

    // Race two concurrent create batch requests for Vendor 1 with different Idempotency-Keys
    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/v1/admin/remittances')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Idempotency-Key', `race-v1-a-${Date.now()}`)
        .send({ vendorUserId: vendor1Id }),
      request(app)
        .post('/api/v1/admin/remittances')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Idempotency-Key', `race-v1-b-${Date.now()}`)
        .send({ vendorUserId: vendor1Id }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const winner = r1.status === 201 ? r1 : r2;
    const batchId = winner.body.remittance.id as string;
    expect(winner.body.remittance.totalCodInr).toBe('1500.00');
    expect(winner.body.remittance.deductionsInr).toBe('200.00');
    expect(winner.body.remittance.netPayableInr).toBe('1300.00');

    // NEFT CSV export decrypts bank account and sanitizes formula prefix (=CMD -> '=CMD)
    const neftRes = await request(app)
      .get(`/api/v1/admin/remittances/${batchId}/neft-csv`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(neftRes.status).toBe(200);
    expect(neftRes.headers['content-type']).toContain('text/csv');
    expect(neftRes.text).toContain('91827364556677');
    expect(neftRes.text).toContain('1300.00');
    expect(neftRes.text).toContain(`"'=CMD(""evil"") Traders"`);

    // Settle via BANK_NEFT -> clears -200.00 wallet deficit (+200.00 credit) while keeping 150.00 hold untouched
    const settleRes = await request(app)
      .post(`/api/v1/admin/remittances/${batchId}/settle`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payoutMethod: 'BANK_NEFT', utrNumber: 'HDFC261128000999' });
    expect(settleRes.status).toBe(200);
    expect(settleRes.body.idempotentReplay).toBe(false);
    expect(settleRes.body.remittance.status).toBe('PAID');

    // Idempotent replay with same UTR does NOT double-credit +200.00
    const replaySettle = await request(app)
      .post(`/api/v1/admin/remittances/${batchId}/settle`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payoutMethod: 'BANK_NEFT', utrNumber: 'HDFC261128000999' });
    expect(replaySettle.status).toBe(200);
    expect(replaySettle.body.idempotentReplay).toBe(true);

    const v1Wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendor1Id } });
    expect(v1Wallet.balanceInr.toFixed(2)).toBe('0.00');
    expect(v1Wallet.holdAmountInr.toFixed(2)).toBe('150.00');
  });

  it('settles via WALLET_CREDIT for full totalCodInr idempotently and enforces vendor RBAC', async () => {
    const s3 = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-REM-V2-${Date.now()}`,
        userId: vendor2Id,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-REM-V2-${Date.now()}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'COD',
        codAmount: '750.00',
        declaredValue: '750.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_JAIPUR,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '60.00',
        customerPriceInr: '90.00',
        gstInr: '13.73',
        canonicalStatus: 'DELIVERED',
      },
    });
    createdShipmentIds.push(s3.id);

    // Vendor blocked from admin remittance endpoints
    const forbiddenPreview = await request(app)
      .get('/api/v1/admin/remittances/preview')
      .set('Authorization', `Bearer ${vendor2Token}`);
    expect(forbiddenPreview.status).toBe(403);

    const createRes = await request(app)
      .post('/api/v1/admin/remittances')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', `v2-batch-${Date.now()}`)
      .send({ vendorUserId: vendor2Id });
    expect(createRes.status).toBe(201);
    const batchId = createRes.body.remittance.id as string;

    const settleRes = await request(app)
      .post(`/api/v1/admin/remittances/${batchId}/settle`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payoutMethod: 'WALLET_CREDIT' });
    expect(settleRes.status).toBe(200);
    expect(settleRes.body.remittance.payoutMethod).toBe('WALLET_CREDIT');
    expect(settleRes.body.remittance.netPayableInr).toBe('750.00');

    // Replay does not double-credit
    const replayRes = await request(app)
      .post(`/api/v1/admin/remittances/${batchId}/settle`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payoutMethod: 'WALLET_CREDIT' });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.idempotentReplay).toBe(true);

    const v2Wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendor2Id } });
    expect(v2Wallet.balanceInr.toFixed(2)).toBe('1050.00');

    // Vendor 1 and Vendor 2 each see only their own batches
    const v1List = await request(app)
      .get('/api/v1/remittances')
      .set('Authorization', `Bearer ${vendor1Token}`);
    expect(v1List.status).toBe(200);
    expect(v1List.body.remittances).toHaveLength(1);
    expect(v1List.body.remittances[0].vendorId).toBe(vendor1Id);

    const v2List = await request(app)
      .get('/api/v1/remittances')
      .set('Authorization', `Bearer ${vendor2Token}`);
    expect(v2List.status).toBe(200);
    expect(v2List.body.remittances).toHaveLength(1);
    expect(v2List.body.remittances[0].vendorId).toBe(vendor2Id);
  });
});
