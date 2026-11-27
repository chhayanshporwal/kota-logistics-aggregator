import { Prisma, type Wallet, type WalletLedger } from '@prisma/client';
import type {
  WalletDto,
  WalletLedgerCategory,
  WalletLedgerEntryDto,
  WalletLedgerResponseDto,
  WalletTxnType,
} from '@mca/shared';
import { prisma } from '../db/prisma';

export class WalletError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'WalletError';
  }
}

interface LockedWalletRow {
  id: string;
  user_id: string;
  balance_inr: Prisma.Decimal;
  hold_amount_inr: Prisma.Decimal;
  credit_limit_inr: Prisma.Decimal;
  updated_at: Date;
}

export function toPaise(value: number | string | Prisma.Decimal): number {
  return Math.round(Number(value) * 100);
}

export function fromPaise(paise: number): string {
  return (paise / 100).toFixed(2);
}

export function serializeWallet(wallet: {
  id: string;
  userId: string;
  balanceInr: Prisma.Decimal | string | number;
  holdAmountInr: Prisma.Decimal | string | number;
  creditLimitInr: Prisma.Decimal | string | number;
  updatedAt: Date;
}): WalletDto {
  const balancePaise = toPaise(wallet.balanceInr);
  const holdPaise = toPaise(wallet.holdAmountInr);
  const creditLimitPaise = toPaise(wallet.creditLimitInr);
  const availablePaise = balancePaise - holdPaise + creditLimitPaise;

  return {
    id: wallet.id,
    userId: wallet.userId,
    balanceInr: fromPaise(balancePaise),
    holdAmountInr: fromPaise(holdPaise),
    creditLimitInr: fromPaise(creditLimitPaise),
    availableBalanceInr: fromPaise(availablePaise),
    updatedAt: wallet.updatedAt.toISOString(),
  };
}

function serializeLockedWallet(row: LockedWalletRow): WalletDto {
  return serializeWallet({
    id: row.id,
    userId: row.user_id,
    balanceInr: row.balance_inr,
    holdAmountInr: row.hold_amount_inr,
    creditLimitInr: row.credit_limit_inr,
    updatedAt: row.updated_at,
  });
}

export function serializeLedgerEntry(entry: WalletLedger): WalletLedgerEntryDto {
  return {
    id: entry.id,
    walletId: entry.walletId,
    txnType: entry.txnType,
    category: entry.category,
    amountInr: fromPaise(toPaise(entry.amountInr)),
    balanceAfterInr: fromPaise(toPaise(entry.balanceAfterInr)),
    idempotencyKey: entry.idempotencyKey,
    referenceId: entry.referenceId,
    createdAt: entry.createdAt.toISOString(),
  };
}

export interface WalletMutationParams {
  userId: string;
  amountInr: number;
  category: WalletLedgerCategory;
  idempotencyKey: string;
  referenceId?: string | null;
  tx?: Prisma.TransactionClient;
}

export interface WalletMutationResult {
  wallet: WalletDto;
  ledgerEntry: WalletLedgerEntryDto;
  idempotentReplay: boolean;
}

async function mutateWallet(
  txnType: WalletTxnType,
  params: WalletMutationParams,
): Promise<WalletMutationResult> {
  const key = params.idempotencyKey.trim();
  if (!key) {
    throw new WalletError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency key is required');
  }
  if (!Number.isFinite(params.amountInr) || params.amountInr <= 0) {
    throw new WalletError(400, 'INVALID_AMOUNT', 'Amount must be a positive number');
  }

  const amountPaise = toPaise(params.amountInr);
  if (amountPaise <= 0) {
    throw new WalletError(400, 'INVALID_AMOUNT', 'Amount must be at least 0.01 INR');
  }

  const execute = async (client: Prisma.TransactionClient): Promise<WalletMutationResult> => {
    // Lock the user's wallet row first so concurrent requests with the same
    // idempotency key serialize cleanly and never race on ledger insertion.
    const lockedRows = await client.$queryRaw<LockedWalletRow[]>`
      SELECT id, user_id, balance_inr, hold_amount_inr, credit_limit_inr, updated_at
      FROM wallets
      WHERE user_id = ${params.userId}::uuid
      FOR UPDATE
    `;

    if (lockedRows.length === 0) {
      throw new WalletError(404, 'WALLET_NOT_FOUND', 'Wallet not found for user');
    }

    const locked = lockedRows[0];

    const existing = await client.walletLedger.findUnique({
      where: { idempotencyKey: key },
    });

    if (existing) {
      const existingPaise = toPaise(existing.amountInr);
      if (
        existing.walletId !== locked.id ||
        existing.txnType !== txnType ||
        existing.category !== params.category ||
        existingPaise !== amountPaise
      ) {
        throw new WalletError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key already used with different transaction parameters',
        );
      }

      return {
        wallet: serializeLockedWallet(locked),
        ledgerEntry: serializeLedgerEntry(existing),
        idempotentReplay: true,
      };
    }

    const balancePaise = toPaise(locked.balance_inr);
    const holdPaise = toPaise(locked.hold_amount_inr);
    const creditLimitPaise = toPaise(locked.credit_limit_inr);

    let newBalancePaise: number;
    if (txnType === 'DEBIT') {
      const availablePaise = balancePaise - holdPaise + creditLimitPaise;
      if (availablePaise < amountPaise) {
        throw new WalletError(
          402,
          'INSUFFICIENT_BALANCE',
          `Insufficient available wallet balance (${fromPaise(availablePaise)} INR available, ${fromPaise(amountPaise)} INR required)`,
        );
      }
      newBalancePaise = balancePaise - amountPaise;
    } else {
      newBalancePaise = balancePaise + amountPaise;
    }

    const amountStr = fromPaise(amountPaise);
    const newBalanceStr = fromPaise(newBalancePaise);

    const updatedWallet: Wallet = await client.wallet.update({
      where: { id: locked.id },
      data: { balanceInr: newBalanceStr },
    });

    const ledgerEntry = await client.walletLedger.create({
      data: {
        walletId: locked.id,
        txnType,
        category: params.category,
        amountInr: amountStr,
        balanceAfterInr: newBalanceStr,
        idempotencyKey: key,
        referenceId: params.referenceId ?? null,
      },
    });

    return {
      wallet: serializeWallet(updatedWallet),
      ledgerEntry: serializeLedgerEntry(ledgerEntry),
      idempotentReplay: false,
    };
  };

  return params.tx ? execute(params.tx) : prisma.$transaction(execute);
}

/** Atomically credits a user's wallet with `SELECT ... FOR UPDATE` and idempotency protection. */
export async function creditWallet(params: WalletMutationParams): Promise<WalletMutationResult> {
  return mutateWallet('CREDIT', params);
}

/** Atomically debits a user's wallet with `SELECT ... FOR UPDATE` and spendable balance checks. */
export async function debitWallet(params: WalletMutationParams): Promise<WalletMutationResult> {
  return mutateWallet('DEBIT', params);
}

export async function getWalletSummary(userId: string): Promise<WalletDto> {
  const wallet = await prisma.wallet.findUnique({ where: { userId } });
  if (!wallet) {
    throw new WalletError(404, 'WALLET_NOT_FOUND', 'Wallet not found for user');
  }
  return serializeWallet(wallet);
}

export async function getWalletLedger(
  userId: string,
  pagination: { page: number; limit: number },
): Promise<WalletLedgerResponseDto> {
  const wallet = await prisma.wallet.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!wallet) {
    throw new WalletError(404, 'WALLET_NOT_FOUND', 'Wallet not found for user');
  }

  const skip = (pagination.page - 1) * pagination.limit;
  const [total, entries] = await Promise.all([
    prisma.walletLedger.count({ where: { walletId: wallet.id } }),
    prisma.walletLedger.findMany({
      where: { walletId: wallet.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: pagination.limit,
    }),
  ]);

  return {
    entries: entries.map(serializeLedgerEntry),
    pagination: {
      page: pagination.page,
      limit: pagination.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / pagination.limit),
    },
  };
}
