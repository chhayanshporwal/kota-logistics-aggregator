import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../../db/prisma';
import {
  creditWallet,
  debitWallet,
  holdWalletAmount,
  releaseWalletHold,
  settleWalletHold,
  WalletError,
} from '../wallet.service';

describe('ACID Wallet Ledger Concurrency & Idempotency', () => {
  const createdUserIds: string[] = [];
  let passwordHash = '';

  beforeAll(async () => {
    passwordHash = await bcrypt.hash('Test@1234', 4);
  });

  afterAll(async () => {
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

  async function createTestUserWithWallet(opts: {
    balanceInr: string;
    holdAmountInr?: string;
    creditLimitInr?: string;
  }): Promise<{ userId: string; walletId: string }> {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const user = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Wallet Test ${suffix}`,
        email: `wallet_test_${suffix}@mca-kota.in`,
        phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(user.id);

    const wallet = await prisma.wallet.create({
      data: {
        userId: user.id,
        balanceInr: opts.balanceInr,
        holdAmountInr: opts.holdAmountInr ?? '0.00',
        creditLimitInr: opts.creditLimitInr ?? '0.00',
      },
    });

    return { userId: user.id, walletId: wallet.id };
  }

  it('prevents double-spend and negative balance drift across 10 concurrent debits', async () => {
    const { userId, walletId } = await createTestUserWithWallet({ balanceInr: '350.00' });

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, idx) =>
        debitWallet({
          userId,
          amountInr: 100,
          category: 'SHIPMENT_BOOKING',
          idempotencyKey: `booking:${userId}:concurrent-${idx}`,
          referenceId: `ORD-${idx}`,
        }),
      ),
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(3);
    expect(rejected).toHaveLength(7);

    for (const r of rejected) {
      expect(r.status).toBe('rejected');
      if (r.status === 'rejected') {
        expect(r.reason).toBeInstanceOf(WalletError);
        expect((r.reason as WalletError).statusCode).toBe(402);
        expect((r.reason as WalletError).code).toBe('INSUFFICIENT_BALANCE');
      }
    }

    const dbWallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(dbWallet.balanceInr.toFixed(2)).toBe('50.00');

    const ledgerRows = await prisma.walletLedger.findMany({
      where: { walletId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(ledgerRows).toHaveLength(3);
    expect(ledgerRows.map((l) => l.balanceAfterInr.toFixed(2))).toEqual([
      '250.00',
      '150.00',
      '50.00',
    ]);
  });

  it('deduplicates 5 concurrent identical debitWallet and creditWallet calls on the same Idempotency-Key', async () => {
    const { userId, walletId } = await createTestUserWithWallet({ balanceInr: '500.00' });

    const debitKey = `booking:${userId}:same-key`;
    const debitResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        debitWallet({
          userId,
          amountInr: 120.5,
          category: 'SHIPMENT_BOOKING',
          idempotencyKey: debitKey,
          referenceId: 'ORD-SAME',
        }),
      ),
    );

    expect(debitResults.filter((r) => !r.idempotentReplay)).toHaveLength(1);
    expect(debitResults.filter((r) => r.idempotentReplay)).toHaveLength(4);
    expect(new Set(debitResults.map((r) => r.ledgerEntry.id)).size).toBe(1);

    const afterDebit = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(afterDebit.balanceInr.toFixed(2)).toBe('379.50');

    const creditKey = `topup:${userId}:same-credit-key`;
    const creditResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        creditWallet({
          userId,
          amountInr: 200.25,
          category: 'WALLET_TOPUP',
          idempotencyKey: creditKey,
          referenceId: 'PAY-SAME',
        }),
      ),
    );

    expect(creditResults.filter((r) => !r.idempotentReplay)).toHaveLength(1);
    expect(creditResults.filter((r) => r.idempotentReplay)).toHaveLength(4);

    const afterCredit = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(afterCredit.balanceInr.toFixed(2)).toBe('579.75');

    const count = await prisma.walletLedger.count({ where: { walletId } });
    expect(count).toBe(2);
  });

  it('rejects reusing an Idempotency-Key with mismatched amount or category with 409 Conflict', async () => {
    const { userId } = await createTestUserWithWallet({ balanceInr: '1000.00' });
    const key = `booking:${userId}:conflict-key`;

    await debitWallet({
      userId,
      amountInr: 100,
      category: 'SHIPMENT_BOOKING',
      idempotencyKey: key,
    });

    await expect(
      debitWallet({
        userId,
        amountInr: 200,
        category: 'SHIPMENT_BOOKING',
        idempotencyKey: key,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });

    await expect(
      creditWallet({
        userId,
        amountInr: 100,
        category: 'CANCELLATION_REFUND',
        idempotencyKey: key,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('accounts for hold_amount_inr and credit_limit_inr in spendable balance', async () => {
    // Available = 500 - 200 + 300 = 600.00
    const { userId, walletId } = await createTestUserWithWallet({
      balanceInr: '500.00',
      holdAmountInr: '200.00',
      creditLimitInr: '300.00',
    });

    await expect(
      debitWallet({
        userId,
        amountInr: 650,
        category: 'SHIPMENT_BOOKING',
        idempotencyKey: `booking:${userId}:over-limit`,
      }),
    ).rejects.toMatchObject({ statusCode: 402, code: 'INSUFFICIENT_BALANCE' });

    const ok = await debitWallet({
      userId,
      amountInr: 550,
      category: 'SHIPMENT_BOOKING',
      idempotencyKey: `booking:${userId}:within-credit`,
    });

    expect(ok.wallet.balanceInr).toBe('-50.00');
    expect(ok.wallet.availableBalanceInr).toBe('50.00');

    const dbWallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(dbWallet.balanceInr.toFixed(2)).toBe('-50.00');
  });

  it('participates cleanly in caller-provided Prisma transactions (rolls back atomically)', async () => {
    const { userId, walletId } = await createTestUserWithWallet({ balanceInr: '400.00' });

    await expect(
      prisma.$transaction(async (tx) => {
        await creditWallet({
          userId,
          amountInr: 100,
          category: 'PAYMENT_GATEWAY',
          idempotencyKey: `pg:${userId}:rollback`,
          tx,
        });
        await debitWallet({
          userId,
          amountInr: 100,
          category: 'SHIPMENT_BOOKING',
          idempotencyKey: `booking:${userId}:rollback`,
          tx,
        });
        throw new Error('Simulated downstream carrier booking failure');
      }),
    ).rejects.toThrow('Simulated downstream carrier booking failure');

    const dbWallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(dbWallet.balanceInr.toFixed(2)).toBe('400.00');
    expect(await prisma.walletLedger.count({ where: { walletId } })).toBe(0);
  });

  it('places hold, settles atomically without double-penalizing availableBalance, and deduplicates concurrent settle calls', async () => {
    const { userId, walletId } = await createTestUserWithWallet({ balanceInr: '500.00' });

    const held = await holdWalletAmount({ userId, amountInr: 120.5 });
    expect(held.balanceInr).toBe('500.00');
    expect(held.holdAmountInr).toBe('120.50');
    expect(held.availableBalanceInr).toBe('379.50');

    const settleKey = `wd:${userId}:MCA-2026-001`;
    const settleResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        settleWalletHold({
          userId,
          amountInr: 120.5,
          category: 'WEIGHT_DISCREPANCY',
          idempotencyKey: settleKey,
          referenceId: 'MCA-2026-001',
        }),
      ),
    );

    expect(settleResults.filter((r) => !r.idempotentReplay)).toHaveLength(1);
    expect(settleResults.filter((r) => r.idempotentReplay)).toHaveLength(4);
    expect(new Set(settleResults.map((r) => r.ledgerEntry.id)).size).toBe(1);

    const dbWallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(dbWallet.balanceInr.toFixed(2)).toBe('379.50');
    expect(dbWallet.holdAmountInr.toFixed(2)).toBe('0.00');

    const ledgerRows = await prisma.walletLedger.findMany({ where: { walletId } });
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0].category).toBe('WEIGHT_DISCREPANCY');
    expect(ledgerRows[0].referenceId).toBe('MCA-2026-001');
    expect(ledgerRows[0].balanceAfterInr.toFixed(2)).toBe('379.50');
  });

  it('releases wallet hold and rejects over-release with 409 HOLD_INSUFFICIENT', async () => {
    const { userId } = await createTestUserWithWallet({ balanceInr: '200.00' });

    await holdWalletAmount({ userId, amountInr: 50 });
    await expect(releaseWalletHold({ userId, amountInr: 60 })).rejects.toMatchObject({
      statusCode: 409,
      code: 'HOLD_INSUFFICIENT',
    });

    const released = await releaseWalletHold({ userId, amountInr: 50 });
    expect(released.holdAmountInr).toBe('0.00');
    expect(released.availableBalanceInr).toBe('200.00');
  });

  it('permits allowNegative only on WEIGHT_DISCREPANCY / RTO_CHARGE and auto-offsets on next top-up', async () => {
    const { userId } = await createTestUserWithWallet({ balanceInr: '20.00' });

    await expect(
      debitWallet({
        userId,
        amountInr: 100,
        category: 'SHIPMENT_BOOKING',
        idempotencyKey: `booking:${userId}:neg-forbidden`,
        allowNegative: true,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'ALLOW_NEGATIVE_NOT_PERMITTED' });

    const rtoDebit = await debitWallet({
      userId,
      amountInr: 75,
      category: 'RTO_CHARGE',
      idempotencyKey: `rto:${userId}:MCA-2026-002`,
      referenceId: 'MCA-2026-002',
      allowNegative: true,
    });
    expect(rtoDebit.wallet.balanceInr).toBe('-55.00');
    expect(rtoDebit.wallet.availableBalanceInr).toBe('-55.00');

    // Negative balance naturally blocks new voluntary bookings
    await expect(
      debitWallet({
        userId,
        amountInr: 10,
        category: 'SHIPMENT_BOOKING',
        idempotencyKey: `booking:${userId}:blocked-neg`,
      }),
    ).rejects.toMatchObject({ statusCode: 402, code: 'INSUFFICIENT_BALANCE' });

    // Next top-up auto-offsets the negative balance
    const topup = await creditWallet({
      userId,
      amountInr: 100,
      category: 'WALLET_TOPUP',
      idempotencyKey: `topup:${userId}:offset`,
    });
    expect(topup.wallet.balanceInr).toBe('45.00');
  });
});
