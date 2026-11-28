import { promises as fs } from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeBulkQueues } from '../../queues/bulk.queue';
import { closeRedisConnections } from '../../queues/redis';
import { closeTrackingQueues } from '../../queues/tracking.queue';
import { processTrackingEvents } from '../../services/tracking.service';
import { fromPaise, toPaise } from '../../services/wallet.service';
import { encrypt } from '../../utils/crypto';
import { signAccessToken } from '../../utils/jwt';

const ORIGIN_KOTA = {
  name: 'Kota Signoff Vendor',
  phone: '9829012345',
  line1: 'Shop 12, Vigyan Nagar',
  city: 'Kota',
  state: 'Rajasthan',
  pincode: '324005',
};

const DEST_JAIPUR = {
  name: 'Jaipur Signoff Buyer',
  phone: '9828012345',
  line1: '45 MI Road',
  city: 'Jaipur',
  state: 'Rajasthan',
  pincode: '302001',
};

describe('MVP Sign-Off End-to-End Lifecycle (M1–M4)', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  let adminToken = '';
  let staffToken = '';
  let vendorId = '';
  let vendorToken = '';
  let dtdcCarrierId = '';
  const initialBalancePaise = 200000; // ₹2000.00

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const pwHash = await bcrypt.hash('Test@1234', 4);

    const [adminLogin, staffLogin] = await Promise.all([
      request(app).post('/api/v1/auth/login').send({
        identifier: 'admin@mca-kota.in',
        password: 'Admin@123',
      }),
      request(app).post('/api/v1/auth/login').send({
        identifier: 'staff@mca-kota.in',
        password: 'Staff@123',
      }),
    ]);
    adminToken = adminLogin.body.accessToken;
    staffToken = staffLogin.body.accessToken;

    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });
    dtdcCarrierId = dtdc.id;

    const vendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `MVP Vendor ${suffix}`,
        email: `mvp_v_${suffix}@mca-kota.in`,
        phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id);
    vendorId = vendor.id;
    vendorToken = signAccessToken(vendor.id, vendor.role);
    await prisma.wallet.create({
      data: { userId: vendor.id, balanceInr: fromPaise(initialBalancePaise) },
    });
    await prisma.vendorProfile.create({
      data: {
        userId: vendor.id,
        businessName: 'Kota Signoff Exports',
        gstin: '08AABCU9603R1ZM',
        pan: 'AABCU9603R',
        bankAccountEnc: encrypt('991122334455', env.encryptionKey),
        ifsc: 'HDFC0001234',
        pickupAddressJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
      },
    });
  });

  afterAll(async () => {
    await closeTrackingQueues();
    await closeBulkQueues();
    await closeRedisConnections();

    if (createdUserIds.length > 0) {
      const shipments = await prisma.shipment.findMany({
        where: { userId: { in: createdUserIds } },
        select: { id: true, labelUrl: true },
      });
      const invoices = await prisma.gstInvoice.findMany({
        where: { userId: { in: createdUserIds } },
        select: { pdfUrl: true },
      });
      const manifestLinks = await prisma.manifestShipment.findMany({
        where: { shipmentId: { in: shipments.map((s) => s.id) } },
        select: { manifestId: true },
      });
      const manifestIds = Array.from(new Set(manifestLinks.map((m) => m.manifestId)));
      const manifests = manifestIds.length
        ? await prisma.hubManifest.findMany({
            where: { id: { in: manifestIds } },
            select: { manifestPdfUrl: true },
          })
        : [];

      for (const s of shipments) {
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
      for (const m of manifests) {
        if (m.manifestPdfUrl) {
          await fs
            .rm(path.join(env.storageLocalPath, m.manifestPdfUrl), { force: true })
            .catch(() => undefined);
        }
      }

      const shipmentIds = shipments.map((s) => s.id);
      if (shipmentIds.length > 0) {
        await prisma.shipmentClaim.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.gstInvoice.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.weightDiscrepancy.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.ndrCase.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.manifestShipment.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipment.updateMany({
          where: { id: { in: shipmentIds } },
          data: { codRemittanceId: null },
        });
        await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
      }
      if (manifestIds.length > 0) {
        await prisma.hubManifest.deleteMany({ where: { id: { in: manifestIds } } });
      }
      await prisma.codRemittance.deleteMany({ where: { vendorId: { in: createdUserIds } } });
      await prisma.notification.deleteMany({
        where: { OR: [{ userId: { in: createdUserIds } }, { targetRole: 'SUPER_ADMIN' }] },
      });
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

  it('executes complete M1-M4 lifecycle with zero financial drift and full RBAC/PII safety', async () => {
    // 1. Rate Comparison across active carriers
    const rateRes = await request(app)
      .post('/api/v1/rates/compare')
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({
        originPincode: '324005',
        destinationPincode: '302001',
        weightKg: 1.0,
        paymentMode: 'PREPAID',
        declaredValueInr: 2000,
        shipmentType: 'PARCEL',
      });
    expect(rateRes.status).toBe(200);
    expect(rateRes.body.options.length).toBeGreaterThanOrEqual(5);
    const allTags = rateRes.body.options.flatMap((o: { tags: string[] }) => o.tags);
    expect(allTags).toContain('CHEAPEST');
    expect(allTags).toContain('FASTEST');
    expect(allTags).toContain('RECOMMENDED');

    // 2. Book Prepaid Shipment A + COD Shipment B idempotently (with 4x6 label + GST invoice)
    const bookA = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', `mvp-a-${suffix}`)
      .send({
        carrierCode: 'DTDC',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValueInr: 2000,
        weightKg: 1.0,
        shipmentType: 'PARCEL',
        origin: ORIGIN_KOTA,
        destination: DEST_JAIPUR,
      });
    expect(bookA.status).toBe(201);
    const shipA = bookA.body.shipment;
    createdShipmentIds.push(shipA.id);

    const bookB = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', `mvp-b-${suffix}`)
      .send({
        carrierCode: 'DTDC',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'COD',
        codAmountInr: 1200,
        declaredValueInr: 1200,
        weightKg: 1.0,
        shipmentType: 'PARCEL',
        origin: ORIGIN_KOTA,
        destination: DEST_JAIPUR,
      });
    expect(bookB.status).toBe(201);
    const shipB = bookB.body.shipment;
    createdShipmentIds.push(shipB.id);

    // Verify 4x6 label & A4 GST Tax Invoice PDFs
    const [labelRes, invRes] = await Promise.all([
      request(app)
        .get(`/api/v1/shipments/${shipA.id}/label`)
        .set('Authorization', `Bearer ${vendorToken}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        }),
      request(app)
        .get(`/api/v1/shipments/${shipA.id}/invoice`)
        .set('Authorization', `Bearer ${vendorToken}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        }),
    ]);
    expect(labelRes.status).toBe(200);
    expect((labelRes.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(invRes.status).toBe(200);
    expect((invRes.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const invA = await prisma.gstInvoice.findUniqueOrThrow({ where: { shipmentId: shipA.id } });
    expect(invA.sacCode).toBe('996812');
    expect(invA.isIntraState).toBe(true);
    expect(toPaise(invA.cgstInr) + toPaise(invA.sgstInr)).toBe(toPaise(shipA.gstInr));

    // 3. Kota Hub Inward Scan -> Weight Discrepancy Hold -> Public /track PII Redaction -> Accept Discrepancy -> Manifest
    const scanA = await request(app)
      .post('/api/v1/hub/scan/inward')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ identifier: shipA.awbNumber, actualWeightKg: 2.0 });
    expect(scanA.status).toBe(200);
    expect(scanA.body.discrepancy).not.toBeNull();
    const discrepancyId = scanA.body.discrepancy.id as string;

    const scanB = await request(app)
      .post('/api/v1/hub/scan/inward')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ identifier: shipB.awbNumber, actualWeightKg: 1.0 });
    expect(scanB.status).toBe(200);

    // Public tracking redacts PII & pricing
    const pubTrack = await request(app).get(`/api/v1/track/${shipA.awbNumber}`);
    expect(pubTrack.status).toBe(200);
    expect(pubTrack.body.originCity).toBe('Kota');
    expect(pubTrack.body.customerPriceInr).toBeUndefined();
    expect(pubTrack.body.originJson).toBeUndefined();
    expect(JSON.stringify(pubTrack.body)).not.toContain('9829012345');

    // Vendor accepts weight discrepancy -> hold released & differential debited
    const acceptDisc = await request(app)
      .post(`/api/v1/discrepancies/${discrepancyId}/accept`)
      .set('Authorization', `Bearer ${vendorToken}`);
    expect(acceptDisc.status).toBe(200);

    // Consolidate A & B into A4 Handover Manifest
    const manifestRes = await request(app)
      .post('/api/v1/hub/manifests')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ carrierId: dtdcCarrierId, shipmentIds: [shipA.id, shipB.id] });
    expect(manifestRes.status).toBe(201);
    expect(manifestRes.body.manifest.parcelCount).toBe(2);

    // 4. Tracking Lifecycle: B -> IN_TRANSIT -> NDR_OPEN -> REATTEMPT -> DELIVERED; A -> LOST_OR_DAMAGED -> Claim PAID
    await processTrackingEvents([
      {
        awbNumber: shipB.awbNumber,
        canonicalStatus: 'IN_TRANSIT',
        rawCarrierStatus: 'IT',
        location: 'Jaipur Hub',
        eventTimestamp: new Date(Date.now() + 1000).toISOString(),
        source: 'WEBHOOK',
      },
      {
        awbNumber: shipB.awbNumber,
        canonicalStatus: 'NDR_OPEN',
        rawCarrierStatus: 'NDR_NA',
        location: 'Jaipur',
        eventTimestamp: new Date(Date.now() + 2000).toISOString(),
        source: 'WEBHOOK',
      },
    ]);

    const ndrCase = await prisma.ndrCase.findFirstOrThrow({
      where: { shipmentId: shipB.id, actionTaken: 'PENDING' },
    });
    const ndrAction = await request(app)
      .post(`/api/v1/ndr/${ndrCase.id}/action`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ action: 'REATTEMPT', updatedInstructions: 'Deliver after 5 PM' });
    expect(ndrAction.status).toBe(200);

    await processTrackingEvents([
      {
        awbNumber: shipB.awbNumber,
        canonicalStatus: 'DELIVERED',
        rawCarrierStatus: 'DLV',
        location: 'Jaipur',
        eventTimestamp: new Date(Date.now() + 3000).toISOString(),
        source: 'WEBHOOK',
      },
      {
        awbNumber: shipA.awbNumber,
        canonicalStatus: 'LOST_OR_DAMAGED',
        rawCarrierStatus: 'LOST',
        location: 'Transit',
        eventTimestamp: new Date(Date.now() + 4000).toISOString(),
        source: 'WEBHOOK',
      },
    ]);

    // Submit & adjudicate Lost Claim on Shipment A
    const claimSubmit = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', `mvp-claim-${suffix}`)
      .send({
        shipmentId: shipA.id,
        reason: 'LOST',
        description: 'Lost during Jaipur linehaul',
        claimedAmountInr: 1200,
      });
    expect(claimSubmit.status).toBe(201);
    const claimId = claimSubmit.body.claim.id as string;

    const claimApprove = await request(app)
      .post(`/api/v1/admin/claims/${claimId}/adjudicate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'APPROVE', approvedAmountInr: 1200, adminNotes: 'Verified lost' });
    expect(claimApprove.status).toBe(200);
    expect(claimApprove.body.claim.status).toBe('PAID');

    // 5. COD Remittance Reconciliation (Settlement Import + Batch + NEFT CSV + Settle)
    const importRes = await request(app)
      .post('/api/v1/admin/remittances/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        settlements: [
          {
            awbNumber: shipB.awbNumber,
            settledAmountInr: 1200,
            settlementRef: `MVP-SET-${suffix}`,
            settledAt: new Date().toISOString(),
          },
        ],
      });
    expect(importRes.status).toBe(200);
    expect(importRes.body.matchedCount).toBe(1);

    const remitCreate = await request(app)
      .post('/api/v1/admin/remittances')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', `mvp-rem-${suffix}`)
      .send({ vendorUserId: vendorId, shipmentIds: [shipB.id] });
    expect(remitCreate.status).toBe(201);
    const batchId = remitCreate.body.remittance.id as string;

    const neftCsv = await request(app)
      .get(`/api/v1/admin/remittances/${batchId}/neft-csv`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(neftCsv.status).toBe(200);
    expect(neftCsv.text).toContain('991122334455');

    const remitSettle = await request(app)
      .post(`/api/v1/admin/remittances/${batchId}/settle`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payoutMethod: 'BANK_NEFT', utrNumber: `UTR-MVP-${suffix}` });
    expect(remitSettle.status).toBe(200);
    expect(remitSettle.body.remittance.status).toBe('PAID');

    // 6. Admin Analytics & Exact Wallet Ledger Paise Reconciliation
    const analyticsRes = await request(app)
      .get('/api/v1/admin/analytics/overview?window=30d')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.body.carrierMatrix).toHaveLength(14);
    expect(analyticsRes.body.kpis.totalShipments).toBeGreaterThanOrEqual(2);

    const [wallet, ledgerRows] = await Promise.all([
      prisma.wallet.findUniqueOrThrow({ where: { userId: vendorId } }),
      prisma.walletLedger.findMany({ where: { wallet: { userId: vendorId } } }),
    ]);

    const netLedgerPaise = ledgerRows.reduce((sum, row) => {
      const amt = toPaise(row.amountInr);
      return row.txnType === 'CREDIT' ? sum + amt : sum - amt;
    }, 0);
    expect(toPaise(wallet.balanceInr)).toBe(initialBalancePaise + netLedgerPaise);
    expect(toPaise(wallet.holdAmountInr)).toBe(0);
  });
});
