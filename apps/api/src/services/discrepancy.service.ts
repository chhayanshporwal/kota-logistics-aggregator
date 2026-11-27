import { Prisma, type DiscrepancyStatus, type UserRole } from '@prisma/client';
import { DISCREPANCY_STATUSES, type WalletDto, type WeightDiscrepancyDto } from '@mca/shared';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { fromPaise, releaseWalletHold, settleWalletHold, toPaise } from './wallet.service';

export class DiscrepancyError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DiscrepancyError';
  }
}

export const listDiscrepanciesQuerySchema = z.object({
  status: z.enum(DISCREPANCY_STATUSES).optional(),
});

export const disputeDiscrepancySchema = z.object({
  disputeReason: z
    .string()
    .trim()
    .min(5, 'Provide a clear dispute reason (at least 5 characters)')
    .max(500),
});

export const resolveDiscrepancySchema = z.object({
  decision: z.enum(['UPHOLD', 'WAIVE']),
  resolutionNotes: z
    .string()
    .trim()
    .min(3, 'Resolution notes are required (at least 3 characters)')
    .max(500),
});

type DiscrepancyWithShipment = Prisma.WeightDiscrepancyGetPayload<{
  include: { shipment: { select: { orderNumber: true; awbNumber: true } } };
}>;

export function serializeDiscrepancy(row: DiscrepancyWithShipment): WeightDiscrepancyDto {
  return {
    id: row.id,
    shipmentId: row.shipmentId,
    orderNumber: row.shipment.orderNumber,
    awbNumber: row.shipment.awbNumber,
    userId: row.userId,
    declaredWeightKg: Number(row.declaredWeightKg).toFixed(3),
    actualWeightKg: Number(row.actualWeightKg).toFixed(3),
    declaredChargeableKg: Number(row.declaredChargeableKg).toFixed(3),
    actualChargeableKg: Number(row.actualChargeableKg).toFixed(3),
    differentialInr: fromPaise(toPaise(row.differentialInr)),
    status: row.status,
    disputeDeadlineAt: row.disputeDeadlineAt.toISOString(),
    disputeReason: row.disputeReason,
    resolutionNotes: row.resolutionNotes,
    resolvedBy: row.resolvedBy,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

interface LockedDiscrepancyRow {
  id: string;
  shipment_id: string;
  user_id: string;
  differential_inr: Prisma.Decimal;
  status: DiscrepancyStatus;
  dispute_deadline_at: Date;
}

async function lockDiscrepancyRow(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<LockedDiscrepancyRow> {
  const rows = await tx.$queryRaw<LockedDiscrepancyRow[]>`
    SELECT id, shipment_id, user_id, differential_inr, status, dispute_deadline_at
    FROM weight_discrepancies
    WHERE id = ${id}::uuid
    FOR UPDATE
  `;
  if (rows.length === 0) {
    throw new DiscrepancyError(404, 'DISCREPANCY_NOT_FOUND', 'Weight discrepancy not found');
  }
  return rows[0];
}

export async function listDiscrepanciesForActor(
  actor: { userId: string; role: UserRole },
  status?: DiscrepancyStatus,
): Promise<WeightDiscrepancyDto[]> {
  const isStaff = actor.role === 'SUPER_ADMIN' || actor.role === 'HUB_OPERATOR';
  const rows = await prisma.weightDiscrepancy.findMany({
    where: {
      ...(isStaff ? {} : { userId: actor.userId }),
      ...(status ? { status } : {}),
    },
    include: { shipment: { select: { orderNumber: true, awbNumber: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  return rows.map(serializeDiscrepancy);
}

/**
 * Owner (or Super Admin) accepts the weight discrepancy: atomically releases the
 * wallet hold, debits `balance_inr` (allowing negative if needed), appends `wallet_ledger`,
 * and marks the discrepancy `ACCEPTED`.
 */
export async function acceptDiscrepancy(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  discrepancyId: string,
): Promise<{ discrepancy: WeightDiscrepancyDto; wallet: WalletDto }> {
  return prisma.$transaction(async (tx) => {
    const locked = await lockDiscrepancyRow(tx, discrepancyId);

    if (actor.role !== 'SUPER_ADMIN' && locked.user_id !== actor.userId) {
      throw new DiscrepancyError(403, 'FORBIDDEN', 'You cannot accept another user’s discrepancy');
    }

    if (locked.status !== 'OPEN' && locked.status !== 'DISPUTED') {
      throw new DiscrepancyError(
        409,
        'DISCREPANCY_ALREADY_RESOLVED',
        `Discrepancy is already ${locked.status}`,
      );
    }

    const shipment = await tx.shipment.findUniqueOrThrow({
      where: { id: locked.shipment_id },
      select: { orderNumber: true },
    });

    const amountInr = toPaise(locked.differential_inr) / 100;
    const settleRes = await settleWalletHold({
      userId: locked.user_id,
      amountInr,
      category: 'WEIGHT_DISCREPANCY',
      idempotencyKey: `discrepancy:${locked.id}`,
      referenceId: shipment.orderNumber,
      allowNegative: true,
      tx,
    });

    const now = new Date();
    const updated = await tx.weightDiscrepancy.update({
      where: { id: locked.id },
      data: {
        status: 'ACCEPTED',
        resolvedBy: actor.userId,
        resolvedAt: now,
      },
      include: { shipment: { select: { orderNumber: true, awbNumber: true } } },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'WEIGHT_DISCREPANCY',
        entityId: locked.id,
        action: 'ACCEPT',
        oldValueJson: { status: locked.status },
        newValueJson: {
          status: 'ACCEPTED',
          settledInr: fromPaise(toPaise(locked.differential_inr)),
          orderNumber: shipment.orderNumber,
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    return { discrepancy: serializeDiscrepancy(updated), wallet: settleRes.wallet };
  });
}

/**
 * Owner disputes an `OPEN` weight discrepancy within `dispute_deadline_at`.
 */
export async function disputeDiscrepancy(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  discrepancyId: string,
  disputeReason: string,
): Promise<WeightDiscrepancyDto> {
  return prisma.$transaction(async (tx) => {
    const locked = await lockDiscrepancyRow(tx, discrepancyId);

    if (locked.user_id !== actor.userId) {
      throw new DiscrepancyError(403, 'FORBIDDEN', 'Only the shipment owner can raise a dispute');
    }

    if (locked.status !== 'OPEN') {
      throw new DiscrepancyError(
        409,
        'DISCREPANCY_NOT_OPEN',
        `Cannot dispute discrepancy in ${locked.status} status`,
      );
    }

    if (new Date() > locked.dispute_deadline_at) {
      throw new DiscrepancyError(
        409,
        'DISPUTE_WINDOW_EXPIRED',
        'Dispute window for this weight discrepancy has expired',
      );
    }

    const updated = await tx.weightDiscrepancy.update({
      where: { id: locked.id },
      data: {
        status: 'DISPUTED',
        disputeReason,
      },
      include: { shipment: { select: { orderNumber: true, awbNumber: true } } },
    });

    await tx.notification.create({
      data: {
        targetRole: 'SUPER_ADMIN',
        type: 'WEIGHT_DISCREPANCY',
        title: `Weight Discrepancy Disputed — ${updated.shipment.orderNumber}`,
        message: `Owner disputed ₹${fromPaise(toPaise(locked.differential_inr))} weight hold: ${disputeReason}`,
        referenceId: updated.shipment.orderNumber,
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'WEIGHT_DISCREPANCY',
        entityId: locked.id,
        action: 'DISPUTE',
        oldValueJson: { status: locked.status },
        newValueJson: { status: 'DISPUTED', disputeReason },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    return serializeDiscrepancy(updated);
  });
}

/**
 * Super Admin resolves an `OPEN` or `DISPUTED` discrepancy:
 * - `UPHOLD`: settles wallet hold into `WEIGHT_DISCREPANCY` debit (`RESOLVED_UPHELD`)
 * - `WAIVE`: releases wallet hold back to spendable balance (`RESOLVED_WAIVED`)
 */
export async function resolveDiscrepancyByAdmin(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  discrepancyId: string,
  input: { decision: 'UPHOLD' | 'WAIVE'; resolutionNotes: string },
): Promise<{ discrepancy: WeightDiscrepancyDto; wallet: WalletDto }> {
  return prisma.$transaction(async (tx) => {
    const locked = await lockDiscrepancyRow(tx, discrepancyId);

    if (locked.status !== 'OPEN' && locked.status !== 'DISPUTED') {
      throw new DiscrepancyError(
        409,
        'DISCREPANCY_ALREADY_RESOLVED',
        `Discrepancy is already ${locked.status}`,
      );
    }

    const shipment = await tx.shipment.findUniqueOrThrow({
      where: { id: locked.shipment_id },
      select: { orderNumber: true },
    });

    const amountInr = toPaise(locked.differential_inr) / 100;
    let wallet: WalletDto;
    let nextStatus: DiscrepancyStatus;

    if (input.decision === 'UPHOLD') {
      const res = await settleWalletHold({
        userId: locked.user_id,
        amountInr,
        category: 'WEIGHT_DISCREPANCY',
        idempotencyKey: `discrepancy:${locked.id}`,
        referenceId: shipment.orderNumber,
        allowNegative: true,
        tx,
      });
      wallet = res.wallet;
      nextStatus = 'RESOLVED_UPHELD';
    } else {
      wallet = await releaseWalletHold({
        userId: locked.user_id,
        amountInr,
        tx,
      });
      nextStatus = 'RESOLVED_WAIVED';
    }

    const now = new Date();
    const updated = await tx.weightDiscrepancy.update({
      where: { id: locked.id },
      data: {
        status: nextStatus,
        resolutionNotes: input.resolutionNotes,
        resolvedBy: actor.userId,
        resolvedAt: now,
      },
      include: { shipment: { select: { orderNumber: true, awbNumber: true } } },
    });

    await tx.notification.create({
      data: {
        userId: locked.user_id,
        type: 'WEIGHT_DISCREPANCY',
        title: `Weight Discrepancy ${input.decision === 'UPHOLD' ? 'Upheld' : 'Waived'} — ${shipment.orderNumber}`,
        message:
          input.decision === 'UPHOLD'
            ? `Admin upheld the ₹${fromPaise(toPaise(locked.differential_inr))} weight charge (${input.resolutionNotes}).`
            : `Admin waived the ₹${fromPaise(toPaise(locked.differential_inr))} weight hold (${input.resolutionNotes}).`,
        referenceId: shipment.orderNumber,
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'WEIGHT_DISCREPANCY',
        entityId: locked.id,
        action: `ADMIN_${input.decision}`,
        oldValueJson: { status: locked.status },
        newValueJson: {
          status: nextStatus,
          resolutionNotes: input.resolutionNotes,
          orderNumber: shipment.orderNumber,
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    return { discrepancy: serializeDiscrepancy(updated), wallet };
  });
}
