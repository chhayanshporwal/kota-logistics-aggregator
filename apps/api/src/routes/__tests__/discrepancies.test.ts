import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { holdWalletAmount } from '../../services/wallet.service';
import { signAccessToken } from '../../utils/jwt';

describe('Weight Discrepancy Lifecycle (/api/v1/discrepancies & /api/v1/admin/discrepancies)', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];
  const createdDiscrepancyIds: string[] = [];

  let adminToken = '';
  let dtdcCarrierId = '';
  let vendorAId = '';
  let vendorAToken = '';
  let vendorBId = '';
  let vendorBToken = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });
    dtdcCarrierId = dtdc.id;

    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'admin@mca-kota.in',
      password: 'Admin@123',
    });
    adminToken = adminLogin.body.accessToken;

    const pwHash = await bcrypt.hash('Test@1234', 4);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const vA = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Discrepancy Vendor A ${suffix}`,
        email: `wd_va_${suffix}@mca-kota.in`,
        phone: `89${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vA.id);
    vendorAId = vA.id;
    vendorAToken = signAccessToken(vA.id, vA.role);
    // Low initial balance (₹30) to test allowNegative: true settlement
    await prisma.wallet.create({ data: { userId: vA.id, balanceInr: '30.00' } });

    const vB = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Discrepancy Vendor B ${suffix}`,
        email: `wd_vb_${suffix}@mca-kota.in`,
        phone: `88${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vB.id);
    vendorBId = vB.id;
    vendorBToken = signAccessToken(vB.id, vB.role);
    await prisma.wallet.create({ data: { userId: vB.id, balanceInr: '500.00' } });
  });

  afterAll(async () => {
    if (createdDiscrepancyIds.length > 0) {
      await prisma.weightDiscrepancy.deleteMany({
        where: { id: { in: createdDiscrepancyIds } },
      });
    }
    if (createdShipmentIds.length > 0) {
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

  async function seedOpenDiscrepancy(opts: {
    userId: string;
    differentialInr: number;
    deadlineHoursOffset: number;
  }) {
    const orderNumber = `MCA-WD-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const s = await prisma.shipment.create({
      data: {
        orderNumber,
        userId: opts.userId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-WD-${Date.now()}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '1000.00',
        originJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
        destJson: { city: 'Mumbai', state: 'Maharashtra', pincode: '400001' },
        declaredWeightKg: '0.500',
        chargeableWeightKg: '0.500',
        actualHubWeightKg: '2.000',
        carrierCostInr: '80.00',
        customerPriceInr: '120.00',
        gstInr: '18.31',
        canonicalStatus: 'RECEIVED_AT_HUB',
      },
    });
    createdShipmentIds.push(s.id);

    await holdWalletAmount({ userId: opts.userId, amountInr: opts.differentialInr });

    const wd = await prisma.weightDiscrepancy.create({
      data: {
        shipmentId: s.id,
        userId: opts.userId,
        declaredWeightKg: '0.500',
        actualWeightKg: '2.000',
        declaredChargeableKg: '0.500',
        actualChargeableKg: '2.000',
        differentialInr: opts.differentialInr.toFixed(2),
        status: 'OPEN',
        disputeDeadlineAt: new Date(Date.now() + opts.deadlineHoursOffset * 3_600_000),
      },
    });
    createdDiscrepancyIds.push(wd.id);
    return { shipment: s, discrepancy: wd };
  }

  it('scopes GET /discrepancies by owner and settles low-balance accept atomically with allowNegative=true', async () => {
    const { shipment, discrepancy } = await seedOpenDiscrepancy({
      userId: vendorAId,
      differentialInr: 100,
      deadlineHoursOffset: 48,
    });

    // Vendor B cannot see Vendor A's discrepancy
    const listB = await request(app)
      .get('/api/v1/discrepancies')
      .set('Authorization', `Bearer ${vendorBToken}`);
    expect(listB.status).toBe(200);
    expect(listB.body.discrepancies.some((d: { id: string }) => d.id === discrepancy.id)).toBe(
      false,
    );

    // Non-admin cannot resolve via admin route
    const nonAdminResolve = await request(app)
      .post(`/api/v1/admin/discrepancies/${discrepancy.id}/resolve`)
      .set('Authorization', `Bearer ${vendorAToken}`)
      .send({ decision: 'WAIVE', resolutionNotes: 'Trying unauthorized waive' });
    expect(nonAdminResolve.status).toBe(403);

    // Concurrent accept + admin resolve -> only 1 succeeds, loser gets 409
    const [acceptRes, adminRes] = await Promise.all([
      request(app)
        .post(`/api/v1/discrepancies/${discrepancy.id}/accept`)
        .set('Authorization', `Bearer ${vendorAToken}`),
      request(app)
        .post(`/api/v1/admin/discrepancies/${discrepancy.id}/resolve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ decision: 'UPHOLD', resolutionNotes: 'Scale verified' }),
    ]);

    expect([acceptRes.status, adminRes.status].sort()).toEqual([200, 409]);

    const walletA = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorAId } });
    // Balance was 30.00, hold was 100.00 -> settled: balance = -70.00, hold = 0.00
    expect(walletA.balanceInr.toFixed(2)).toBe('-70.00');
    expect(walletA.holdAmountInr.toFixed(2)).toBe('0.00');

    const ledger = await prisma.walletLedger.findMany({ where: { walletId: walletA.id } });
    expect(ledger).toHaveLength(1);
    expect(ledger[0].referenceId).toBe(shipment.orderNumber);
    expect(ledger[0].category).toBe('WEIGHT_DISCREPANCY');
  });

  it('supports owner dispute within window, admin WAIVE hold release, and rejects expired dispute window (409)', async () => {
    const { discrepancy: activeWd } = await seedOpenDiscrepancy({
      userId: vendorBId,
      differentialInr: 120,
      deadlineHoursOffset: 24,
    });

    const disputeRes = await request(app)
      .post(`/api/v1/discrepancies/${activeWd.id}/dispute`)
      .set('Authorization', `Bearer ${vendorBToken}`)
      .send({ disputeReason: 'Box dimensions were smaller than measured' });

    expect(disputeRes.status).toBe(200);
    expect(disputeRes.body.discrepancy.status).toBe('DISPUTED');

    const waiveRes = await request(app)
      .post(`/api/v1/admin/discrepancies/${activeWd.id}/resolve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'WAIVE', resolutionNotes: 'Scale calibration verified; waiving hold' });

    expect(waiveRes.status).toBe(200);
    expect(waiveRes.body.discrepancy.status).toBe('RESOLVED_WAIVED');
    expect(waiveRes.body.wallet.balanceInr).toBe('500.00');
    expect(waiveRes.body.wallet.holdAmountInr).toBe('0.00');

    // Expired window -> 409 DISPUTE_WINDOW_EXPIRED
    const { discrepancy: expiredWd } = await seedOpenDiscrepancy({
      userId: vendorBId,
      differentialInr: 50,
      deadlineHoursOffset: -2,
    });

    const expiredDispute = await request(app)
      .post(`/api/v1/discrepancies/${expiredWd.id}/dispute`)
      .set('Authorization', `Bearer ${vendorBToken}`)
      .send({ disputeReason: 'Late dispute attempt' });

    expect(expiredDispute.status).toBe(409);
    expect(expiredDispute.body.code).toBe('DISPUTE_WINDOW_EXPIRED');
  });
});
