import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { signAccessToken } from '../../utils/jwt';

const ORIGIN_KOTA = {
  name: 'Kota Sender',
  phone: '9829012345',
  line1: 'Shop 12, Vigyan Nagar',
  city: 'Kota',
  state: 'Rajasthan',
  pincode: '324005',
};

const DEST_DELHI = {
  name: 'Delhi Buyer',
  phone: '9811012345',
  line1: 'Connaught Place',
  city: 'New Delhi',
  state: 'Delhi',
  pincode: '110001',
};

describe('Lost / Damaged Insurance Claims (FR-CLM)', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];

  let adminToken = '';
  let vendorId = '';
  let vendorToken = '';
  let otherUserId = '';
  let otherUserToken = '';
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

    const vendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Claim Vendor ${suffix}`,
        email: `clm_v_${suffix}@mca-kota.in`,
        phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id);
    vendorId = vendor.id;
    vendorToken = signAccessToken(vendor.id, vendor.role);
    await prisma.wallet.create({ data: { userId: vendor.id, balanceInr: '100.00' } });

    const other = await prisma.user.create({
      data: {
        role: 'RETAIL_CUSTOMER',
        name: `Claim Other ${suffix}`,
        email: `clm_o_${suffix}@mca-kota.in`,
        phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'UNVERIFIED',
      },
    });
    createdUserIds.push(other.id);
    otherUserId = other.id;
    otherUserToken = signAccessToken(other.id, other.role);
    await prisma.wallet.create({ data: { userId: other.id, balanceInr: '0.00' } });
  });

  afterAll(async () => {
    if (createdShipmentIds.length > 0) {
      await prisma.shipmentClaim.deleteMany({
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

  it('enforces Idempotency-Key, status, ownership, claimWindowDays, and duplicate-claim guards', async () => {
    const inTransit = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-CLM-IT-${Date.now()}`,
        userId: vendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-CLM-IT-${Date.now()}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '2000.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_DELHI,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '60.00',
        customerPriceInr: '90.00',
        gstInr: '13.73',
        canonicalStatus: 'IN_TRANSIT',
      },
    });
    createdShipmentIds.push(inTransit.id);

    // Missing Idempotency-Key -> 400
    const noKey = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ shipmentId: inTransit.id, reason: 'LOST', description: 'Parcel lost in hub' });
    expect(noKey.status).toBe(400);

    // Non-LOST_OR_DAMAGED -> 409
    const badStatus = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', `clm-bad-${Date.now()}`)
      .send({ shipmentId: inTransit.id, reason: 'LOST', description: 'Parcel lost in transit' });
    expect(badStatus.status).toBe(409);

    // Expired claim window (DTDC default claimWindowDays = 7; event 12 days ago -> 409)
    const expiredShip = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-CLM-EXP-${Date.now()}`,
        userId: vendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-CLM-EXP-${Date.now()}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '2000.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_DELHI,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '60.00',
        customerPriceInr: '90.00',
        gstInr: '13.73',
        canonicalStatus: 'LOST_OR_DAMAGED',
      },
    });
    createdShipmentIds.push(expiredShip.id);
    await prisma.trackingEvent.create({
      data: {
        shipmentId: expiredShip.id,
        canonicalStatus: 'LOST_OR_DAMAGED',
        rawCarrierStatus: 'LOST',
        eventTimestamp: new Date(Date.now() - 12 * 24 * 60 * 60 * 1000),
        source: 'WEBHOOK',
      },
    });

    // Cross-user forbidden -> 403
    const crossUser = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${otherUserToken}`)
      .set('Idempotency-Key', `clm-cross-${Date.now()}`)
      .send({ shipmentId: expiredShip.id, reason: 'LOST', description: 'Unauthorized claim' });
    expect(crossUser.status).toBe(403);

    const expiredRes = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', `clm-exp-${Date.now()}`)
      .send({ shipmentId: expiredShip.id, reason: 'LOST', description: 'Filed too late' });
    expect(expiredRes.status).toBe(409);
    expect(expiredRes.body.code).toBe('CLAIM_WINDOW_EXPIRED');
  });

  it('submits claim idempotently, blocks over-cap payout, runs concurrent APPROVE atomically (1 payout), and supports REJECT', async () => {
    // DTDC liabilityCapInr = 1500.00; declaredValue = 4000.00; claimedAmountInr = 2500.00
    // Strict cap: min(2500, 4000, 1500) = 1500.00
    const lostShip = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-CLM-OK-${Date.now()}`,
        userId: vendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-CLM-OK-${Date.now()}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '4000.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_DELHI,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '60.00',
        customerPriceInr: '90.00',
        gstInr: '13.73',
        canonicalStatus: 'LOST_OR_DAMAGED',
      },
    });
    createdShipmentIds.push(lostShip.id);
    await prisma.trackingEvent.create({
      data: {
        shipmentId: lostShip.id,
        canonicalStatus: 'LOST_OR_DAMAGED',
        rawCarrierStatus: 'LOST',
        eventTimestamp: new Date(Date.now() - 2 * 60 * 60 * 1000),
        source: 'WEBHOOK',
      },
    });

    const idempKey = `clm-happy-${Date.now()}`;
    const createRes = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', idempKey)
      .send({
        shipmentId: lostShip.id,
        reason: 'LOST',
        description: 'Parcel confirmed lost at transit hub',
        claimedAmountInr: 2500,
        evidenceUrls: ['https://example.com/pod-lost.png'],
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.idempotentReplay).toBe(false);
    expect(createRes.body.claim.claimNumber).toMatch(/^CLM-\d{8}-[0-9A-F]{6}$/);
    expect(createRes.body.claim.liabilityCapInr).toBe('1500.00');

    const claimId = createRes.body.claim.id as string;

    // Idempotent replay -> 200
    const replayRes = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', idempKey)
      .send({
        shipmentId: lostShip.id,
        reason: 'LOST',
        description: 'Parcel confirmed lost at transit hub',
        claimedAmountInr: 2500,
      });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.idempotentReplay).toBe(true);

    // Duplicate claim on same shipment with different key -> 409
    const dupRes = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', `clm-dup-${Date.now()}`)
      .send({
        shipmentId: lostShip.id,
        reason: 'LOST',
        description: 'Duplicate claim attempt',
      });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.code).toBe('CLAIM_ALREADY_EXISTS');

    // Non-admin blocked from /api/v1/admin/claims -> 403
    const nonAdmin = await request(app)
      .get('/api/v1/admin/claims')
      .set('Authorization', `Bearer ${vendorToken}`);
    expect(nonAdmin.status).toBe(403);

    // Move to UNDER_REVIEW
    const reviewRes = await request(app)
      .post(`/api/v1/admin/claims/${claimId}/adjudicate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'UNDER_REVIEW', adminNotes: 'Verifying carrier incident report' });
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.claim.status).toBe('UNDER_REVIEW');

    // Attempt over-cap approval (1600 > 1500 cap) -> 400
    const overCap = await request(app)
      .post(`/api/v1/admin/claims/${claimId}/adjudicate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'APPROVE', approvedAmountInr: 1600 });
    expect(overCap.status).toBe(400);
    expect(overCap.body.code).toBe('CLAIM_CAP_EXCEEDED');

    // Concurrency: 5 simultaneous APPROVE calls -> 1 succeeds (200), 4 return 409, single CLAIM_PAYOUT ledger entry
    const race = await Promise.all(
      Array.from({ length: 5 }).map(() =>
        request(app)
          .post(`/api/v1/admin/claims/${claimId}/adjudicate`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({
            decision: 'APPROVE',
            approvedAmountInr: 1450.25,
            adminNotes: 'Approved within carrier cap',
          }),
      ),
    );
    const okCount = race.filter((r) => r.status === 200).length;
    const conflictCount = race.filter((r) => r.status === 409).length;
    expect(okCount).toBe(1);
    expect(conflictCount).toBe(4);

    const vendorWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorId } });
    expect(vendorWallet.balanceInr.toFixed(2)).toBe('1550.25');

    const payoutLedgers = await prisma.walletLedger.findMany({
      where: { walletId: vendorWallet.id, category: 'CLAIM_PAYOUT' },
    });
    expect(payoutLedgers).toHaveLength(1);
    expect(payoutLedgers[0].amountInr.toFixed(2)).toBe('1450.25');

    // REJECT flow on another shipment leaves wallet untouched
    const damagedShip = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-CLM-DMG-${Date.now()}`,
        userId: otherUserId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-CLM-DMG-${Date.now()}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '900.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_DELHI,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '60.00',
        customerPriceInr: '90.00',
        gstInr: '13.73',
        canonicalStatus: 'LOST_OR_DAMAGED',
      },
    });
    createdShipmentIds.push(damagedShip.id);

    const dmgClaimRes = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${otherUserToken}`)
      .set('Idempotency-Key', `clm-dmg-${Date.now()}`)
      .send({
        shipmentId: damagedShip.id,
        reason: 'DAMAGED',
        description: 'Box crushed on arrival',
      });
    expect(dmgClaimRes.status).toBe(201);
    const dmgClaimId = dmgClaimRes.body.claim.id as string;

    const rejectNoNotes = await request(app)
      .post(`/api/v1/admin/claims/${dmgClaimId}/adjudicate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'REJECT' });
    expect(rejectNoNotes.status).toBe(400);

    const rejectOk = await request(app)
      .post(`/api/v1/admin/claims/${dmgClaimId}/adjudicate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'REJECT', adminNotes: 'Insufficient packaging per carrier inspection' });
    expect(rejectOk.status).toBe(200);
    expect(rejectOk.body.claim.status).toBe('REJECTED');

    const otherWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: otherUserId } });
    expect(otherWallet.balanceInr.toFixed(2)).toBe('0.00');

    // FOV insured shipment uses insuredValueInr as effectiveCoverageCap instead of base carrier liabilityCapInr (1500)
    const insuredShip = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-CLM-FOV-${Date.now()}`,
        userId: vendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-CLM-FOV-${Date.now()}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '20000.00',
        insuranceOpted: true,
        insuredValueInr: '15000.00',
        insuranceFeeInr: '150.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_DELHI,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '60.00',
        customerPriceInr: '240.00',
        gstInr: '36.61',
        canonicalStatus: 'LOST_OR_DAMAGED',
      },
    });
    createdShipmentIds.push(insuredShip.id);

    const fovClaimRes = await request(app)
      .post('/api/v1/claims')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', `clm-fov-${Date.now()}`)
      .send({
        shipmentId: insuredShip.id,
        reason: 'LOST',
        description: 'FOV insured parcel lost in transit',
        claimedAmountInr: 12000,
      });
    expect(fovClaimRes.status).toBe(201);
    expect(fovClaimRes.body.claim.liabilityCapInr).toBe('15000.00');

    const fovApproveRes = await request(app)
      .post(`/api/v1/admin/claims/${fovClaimRes.body.claim.id}/adjudicate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        decision: 'APPROVE',
        approvedAmountInr: 12000,
        adminNotes: 'Approved within FOV coverage cap',
      });
    expect(fovApproveRes.status).toBe(200);
    expect(fovApproveRes.body.claim.approvedAmountInr).toBe('12000.00');
  });
});
