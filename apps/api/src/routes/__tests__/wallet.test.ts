import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { signAccessToken } from '../../utils/jwt';

describe('Wallet & Payment Gateway Stub API (/api/v1/wallet)', () => {
  let staffToken = '';
  let testUserId = '';
  let testWalletId = '';
  let testUserToken = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);

    const staffRes = await request(app).post('/api/v1/auth/login').send({
      identifier: 'staff@mca-kota.in',
      password: 'Staff@123',
    });
    staffToken = staffRes.body.accessToken;

    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const passwordHash = await bcrypt.hash('Customer@123', 4);
    const user = await prisma.user.create({
      data: {
        role: 'RETAIL_CUSTOMER',
        name: `Wallet Route User ${suffix}`,
        email: `wallet_route_${suffix}@mca-kota.in`,
        phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash,
        kycStatus: 'APPROVED',
      },
    });
    testUserId = user.id;
    testUserToken = signAccessToken(user.id, user.role);

    const wallet = await prisma.wallet.create({
      data: {
        userId: user.id,
        balanceInr: '100.00',
        holdAmountInr: '15.00',
        creditLimitInr: '0.00',
      },
    });
    testWalletId = wallet.id;
  });

  afterAll(async () => {
    if (testWalletId) {
      await prisma.walletLedger.deleteMany({ where: { walletId: testWalletId } });
      await prisma.wallet.deleteMany({ where: { id: testWalletId } });
    }
    if (testUserId) {
      await prisma.user.deleteMany({ where: { id: testUserId } });
    }
    await prisma.$disconnect();
  });

  it('enforces RBAC: 401 unauthenticated and 403 for HUB_OPERATOR', async () => {
    expect((await request(app).get('/api/v1/wallet')).status).toBe(401);
    expect(
      (await request(app).get('/api/v1/wallet').set('Authorization', `Bearer ${staffToken}`))
        .status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/v1/wallet/topup/initiate')
          .set('Authorization', `Bearer ${staffToken}`)
          .send({ amountInr: 500 })
      ).status,
    ).toBe(403);
  });

  it('returns wallet summary including computed availableBalanceInr', async () => {
    const res = await request(app)
      .get('/api/v1/wallet')
      .set('Authorization', `Bearer ${testUserToken}`);

    expect(res.status).toBe(200);
    expect(res.body.wallet).toMatchObject({
      id: testWalletId,
      userId: testUserId,
      balanceInr: '100.00',
      holdAmountInr: '15.00',
      creditLimitInr: '0.00',
      availableBalanceInr: '85.00',
    });
  });

  it('initiates and completes top-up idempotently, rejecting missing Idempotency-Key and tampered signatures', async () => {
    const initRes = await request(app)
      .post('/api/v1/wallet/topup/initiate')
      .set('Authorization', `Bearer ${testUserToken}`)
      .send({ amountInr: 500, provider: 'RAZORPAY_STUB' });

    expect(initRes.status).toBe(201);
    expect(initRes.body.gatewayOrderId).toMatch(/^order_stub_/);
    expect(initRes.body.stubConfirmation).toBeDefined();

    const { gatewayOrderId, stubConfirmation } = initRes.body;

    // Missing Idempotency-Key -> 400
    const missingKey = await request(app)
      .post('/api/v1/wallet/topup')
      .set('Authorization', `Bearer ${testUserToken}`)
      .send({
        amountInr: 500,
        gatewayOrderId,
        gatewayPaymentId: stubConfirmation.gatewayPaymentId,
        gatewaySignature: stubConfirmation.gatewaySignature,
      });
    expect(missingKey.status).toBe(400);

    // Tampered gatewaySignature -> 400
    const badSig = await request(app)
      .post('/api/v1/wallet/topup')
      .set('Authorization', `Bearer ${testUserToken}`)
      .set('Idempotency-Key', 'topup-key-bad-sig')
      .send({
        amountInr: 500,
        gatewayOrderId,
        gatewayPaymentId: stubConfirmation.gatewayPaymentId,
        gatewaySignature: '0'.repeat(64),
      });
    expect(badSig.status).toBe(400);

    // Valid top-up -> 201
    const confirmRes = await request(app)
      .post('/api/v1/wallet/topup')
      .set('Authorization', `Bearer ${testUserToken}`)
      .set('Idempotency-Key', 'topup-key-1')
      .send({
        amountInr: 500,
        gatewayOrderId,
        gatewayPaymentId: stubConfirmation.gatewayPaymentId,
        gatewaySignature: stubConfirmation.gatewaySignature,
      });

    expect(confirmRes.status).toBe(201);
    expect(confirmRes.body.idempotentReplay).toBe(false);
    expect(confirmRes.body.wallet.balanceInr).toBe('600.00');
    expect(confirmRes.body.wallet.availableBalanceInr).toBe('585.00');
    expect(confirmRes.body.ledgerEntry.category).toBe('WALLET_TOPUP');
    expect(confirmRes.body.ledgerEntry.idempotencyKey).toBe(`topup:${testUserId}:topup-key-1`);

    // Replay same Idempotency-Key -> 200 without second credit
    const replayRes = await request(app)
      .post('/api/v1/wallet/topup')
      .set('Authorization', `Bearer ${testUserToken}`)
      .set('Idempotency-Key', 'topup-key-1')
      .send({
        amountInr: 500,
        gatewayOrderId,
        gatewayPaymentId: stubConfirmation.gatewayPaymentId,
        gatewaySignature: stubConfirmation.gatewaySignature,
      });

    expect(replayRes.status).toBe(200);
    expect(replayRes.body.idempotentReplay).toBe(true);
    expect(replayRes.body.wallet.balanceInr).toBe('600.00');
  });

  it('paginates wallet ledger newest-first and rejects invalid amounts/limits', async () => {
    const lowAmt = await request(app)
      .post('/api/v1/wallet/topup/initiate')
      .set('Authorization', `Bearer ${testUserToken}`)
      .send({ amountInr: 5 });
    expect(lowAmt.status).toBe(400);

    // Add 2 more top-ups so we have 3 ledger rows total
    for (let i = 2; i <= 3; i++) {
      const init = await request(app)
        .post('/api/v1/wallet/topup/initiate')
        .set('Authorization', `Bearer ${testUserToken}`)
        .send({ amountInr: 100 * i });
      const conf = await request(app)
        .post('/api/v1/wallet/topup')
        .set('Authorization', `Bearer ${testUserToken}`)
        .set('Idempotency-Key', `topup-key-${i}`)
        .send({
          amountInr: 100 * i,
          gatewayOrderId: init.body.gatewayOrderId,
          gatewayPaymentId: init.body.stubConfirmation.gatewayPaymentId,
          gatewaySignature: init.body.stubConfirmation.gatewaySignature,
        });
      expect(conf.status).toBe(201);
    }

    const page1 = await request(app)
      .get('/api/v1/wallet/ledger?page=1&limit=2')
      .set('Authorization', `Bearer ${testUserToken}`);
    expect(page1.status).toBe(200);
    expect(page1.body.entries).toHaveLength(2);
    expect(page1.body.pagination).toEqual({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
    });
    // Newest first: 300.00 then 200.00
    expect(page1.body.entries[0].amountInr).toBe('300.00');
    expect(page1.body.entries[1].amountInr).toBe('200.00');

    const badLimit = await request(app)
      .get('/api/v1/wallet/ledger?page=1&limit=500')
      .set('Authorization', `Bearer ${testUserToken}`);
    expect(badLimit.status).toBe(400);
  });
});
