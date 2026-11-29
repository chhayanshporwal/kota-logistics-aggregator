import { randomBytes } from 'crypto';
import {
  Prisma,
  type ClaimReason,
  type ClaimStatus,
  type ShipmentClaim,
  type UserRole,
} from '@prisma/client';
import {
  CLAIM_REASONS,
  CLAIM_STATUSES,
  type ShipmentClaimDto,
  type ShipmentClaimListResponseDto,
} from '@mca/shared';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { creditWallet, fromPaise, toPaise } from './wallet.service';

export class ClaimError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ClaimError';
  }
}

export const createClaimSchema = z.object({
  shipmentId: z.string().uuid('Valid shipmentId is required'),
  reason: z.enum(CLAIM_REASONS),
  description: z
    .string()
    .trim()
    .min(5, 'Description must be at least 5 characters')
    .max(2000, 'Description must not exceed 2000 characters'),
  claimedAmountInr: z.coerce
    .number()
    .finite()
    .positive('Claimed amount must be greater than 0')
    .max(100_000_000)
    .optional(),
  evidenceUrls: z
    .array(
      z
        .string()
        .trim()
        .url('Each evidence URL must be a valid URL')
        .refine(
          (u) => u.startsWith('https://') || u.startsWith('http://'),
          'Evidence URLs must use http:// or https://',
        ),
    )
    .max(10)
    .optional(),
});

export const listClaimsQuerySchema = z.object({
  status: z.enum(CLAIM_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const adjudicateClaimSchema = z
  .object({
    decision: z.enum(['UNDER_REVIEW', 'APPROVE', 'REJECT']),
    approvedAmountInr: z.coerce
      .number()
      .finite()
      .positive('Approved amount must be greater than 0')
      .max(100_000_000)
      .optional(),
    adminNotes: z.string().trim().max(1000).optional(),
  })
  .refine(
    (d) => d.decision !== 'REJECT' || Boolean(d.adminNotes && d.adminNotes.trim().length >= 3),
    {
      message: 'adminNotes (min 3 characters) are required when rejecting a claim',
      path: ['adminNotes'],
    },
  );

type ClaimWithRelations = ShipmentClaim & {
  shipment: { orderNumber: string; awbNumber: string | null };
  carrier: { code: string; name: string };
  user?: { name: string; email: string };
};

export function serializeClaim(c: ClaimWithRelations): ShipmentClaimDto {
  return {
    id: c.id,
    claimNumber: c.claimNumber,
    shipmentId: c.shipmentId,
    orderNumber: c.shipment.orderNumber,
    awbNumber: c.shipment.awbNumber,
    userId: c.userId,
    ...(c.user ? { ownerName: c.user.name, ownerEmail: c.user.email } : {}),
    carrierId: c.carrierId,
    carrierCode: c.carrier.code,
    carrierName: c.carrier.name,
    reason: c.reason,
    description: c.description,
    evidenceUrls: Array.isArray(c.evidenceUrlsJson) ? (c.evidenceUrlsJson as string[]) : [],
    declaredValueInr: fromPaise(toPaise(c.declaredValueInr)),
    claimedAmountInr: fromPaise(toPaise(c.claimedAmountInr)),
    liabilityCapInr: fromPaise(toPaise(c.liabilityCapInr)),
    approvedAmountInr: c.approvedAmountInr ? fromPaise(toPaise(c.approvedAmountInr)) : null,
    status: c.status,
    adminNotes: c.adminNotes,
    reviewedBy: c.reviewedBy,
    reviewedAt: c.reviewedAt ? c.reviewedAt.toISOString() : null,
    paidAt: c.paidAt ? c.paidAt.toISOString() : null,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

function generateClaimNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = randomBytes(3).toString('hex').toUpperCase();
  return `CLM-${datePart}-${randPart}`;
}

interface LockedShipmentForClaim {
  id: string;
  order_number: string;
  awb_number: string | null;
  user_id: string;
  carrier_id: string;
  declared_value: Prisma.Decimal;
  insurance_opted: boolean;
  insured_value_inr: Prisma.Decimal;
  canonical_status: string;
  updated_at: Date;
}

/**
 * Files a Lost/Damaged insurance claim idempotently on a `LOST_OR_DAMAGED`
 * shipment within `carrier_configs.claimWindowDays`, snapshotting `liabilityCapInr`.
 */
export async function submitShipmentClaim(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  rawIdempotencyKey: string,
  payload: z.infer<typeof createClaimSchema>,
): Promise<{ claim: ShipmentClaimDto; idempotentReplay: boolean }> {
  const key = rawIdempotencyKey.trim();
  if (!key) {
    throw new ClaimError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required');
  }

  const existingReplay = await prisma.shipmentClaim.findUnique({
    where: { idempotencyKey: key },
    include: {
      shipment: { select: { orderNumber: true, awbNumber: true } },
      carrier: { select: { code: true, name: true } },
      user: { select: { name: true, email: true } },
    },
  });

  if (existingReplay) {
    if (
      existingReplay.shipmentId !== payload.shipmentId ||
      existingReplay.reason !== payload.reason ||
      (existingReplay.userId !== actor.userId && actor.role !== 'SUPER_ADMIN')
    ) {
      throw new ClaimError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key already used for a different claim',
      );
    }
    return { claim: serializeClaim(existingReplay), idempotentReplay: true };
  }

  return prisma.$transaction(async (tx) => {
    const concurrentExisting = await tx.shipmentClaim.findUnique({
      where: { idempotencyKey: key },
      include: {
        shipment: { select: { orderNumber: true, awbNumber: true } },
        carrier: { select: { code: true, name: true } },
        user: { select: { name: true, email: true } },
      },
    });
    if (concurrentExisting) {
      if (
        concurrentExisting.shipmentId !== payload.shipmentId ||
        concurrentExisting.reason !== payload.reason ||
        (concurrentExisting.userId !== actor.userId && actor.role !== 'SUPER_ADMIN')
      ) {
        throw new ClaimError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key already used for a different claim',
        );
      }
      return { claim: serializeClaim(concurrentExisting), idempotentReplay: true };
    }

    const lockedShipments = await tx.$queryRaw<LockedShipmentForClaim[]>`
      SELECT id, order_number, awb_number, user_id, carrier_id, declared_value,
             insurance_opted, insured_value_inr, canonical_status, updated_at
      FROM shipments
      WHERE id = ${payload.shipmentId}::uuid
      FOR UPDATE
    `;
    if (lockedShipments.length === 0) {
      throw new ClaimError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
    }
    const ship = lockedShipments[0];

    if (actor.role !== 'SUPER_ADMIN' && ship.user_id !== actor.userId) {
      throw new ClaimError(403, 'FORBIDDEN', 'You do not have permission to file a claim for this shipment');
    }

    if (ship.canonical_status !== 'LOST_OR_DAMAGED') {
      throw new ClaimError(
        409,
        'INVALID_SHIPMENT_STATUS',
        `Claims can only be filed for LOST_OR_DAMAGED shipments (current status: ${ship.canonical_status})`,
      );
    }

    const priorClaim = await tx.shipmentClaim.findUnique({
      where: { shipmentId: ship.id },
      select: { id: true },
    });
    if (priorClaim) {
      throw new ClaimError(
        409,
        'CLAIM_ALREADY_EXISTS',
        'A claim has already been submitted for this shipment',
      );
    }

    const config = await tx.carrierConfig.findUnique({
      where: { carrierId: ship.carrier_id },
      select: { claimWindowDays: true, liabilityCapInr: true },
    });
    if (!config) {
      throw new ClaimError(500, 'CARRIER_CONFIG_MISSING', 'Carrier configuration not found');
    }

    const lostEvent = await tx.trackingEvent.findFirst({
      where: { shipmentId: ship.id, canonicalStatus: 'LOST_OR_DAMAGED' },
      orderBy: [{ eventTimestamp: 'desc' }, { createdAt: 'desc' }],
      select: { eventTimestamp: true },
    });
    const incidentAt = lostEvent?.eventTimestamp ?? ship.updated_at;
    const deadlineAt = new Date(incidentAt.getTime() + config.claimWindowDays * 24 * 60 * 60 * 1000);
    if (new Date() > deadlineAt) {
      throw new ClaimError(
        409,
        'CLAIM_WINDOW_EXPIRED',
        `Carrier claim window of ${config.claimWindowDays} days has expired for this shipment`,
      );
    }

    const declaredValuePaise = toPaise(ship.declared_value);
    const insuredValuePaise = toPaise(ship.insured_value_inr);
    const effectiveCoverageCapPaise = ship.insurance_opted
      ? insuredValuePaise
      : toPaise(config.liabilityCapInr);
    const maxClaimablePaise = Math.min(declaredValuePaise, effectiveCoverageCapPaise);
    const claimedAmountPaise =
      payload.claimedAmountInr !== undefined
        ? toPaise(payload.claimedAmountInr)
        : maxClaimablePaise;

    if (claimedAmountPaise <= 0 || claimedAmountPaise > declaredValuePaise) {
      throw new ClaimError(
        400,
        'INVALID_CLAIM_AMOUNT',
        `Claimed amount must be positive and cannot exceed declared value (₹${fromPaise(declaredValuePaise)})`,
      );
    }

    const claimNumber = generateClaimNumber();
    const created = await tx.shipmentClaim.create({
      data: {
        claimNumber,
        shipmentId: ship.id,
        userId: ship.user_id,
        carrierId: ship.carrier_id,
        reason: payload.reason,
        description: payload.description,
        evidenceUrlsJson: payload.evidenceUrls ?? [],
        declaredValueInr: fromPaise(declaredValuePaise),
        claimedAmountInr: fromPaise(claimedAmountPaise),
        liabilityCapInr: fromPaise(effectiveCoverageCapPaise),
        status: 'SUBMITTED',
        idempotencyKey: key,
      },
      include: {
        shipment: { select: { orderNumber: true, awbNumber: true } },
        carrier: { select: { code: true, name: true } },
        user: { select: { name: true, email: true } },
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'SHIPMENT_CLAIM',
        entityId: created.id,
        action: 'CREATE',
        newValueJson: {
          claimNumber,
          shipmentId: ship.id,
          reason: payload.reason,
          claimedAmountInr: fromPaise(claimedAmountPaise),
          liabilityCapInr: fromPaise(effectiveCoverageCapPaise),
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    await tx.notification.create({
      data: {
        targetRole: 'SUPER_ADMIN',
        type: 'CLAIM_UPDATE',
        title: `New Insurance Claim — ${claimNumber}`,
        message: `${payload.reason} claim filed for ${ship.awb_number ?? ship.order_number} (₹${fromPaise(claimedAmountPaise)} claimed, cap ₹${fromPaise(effectiveCoverageCapPaise)}).`,
        referenceId: claimNumber,
      },
    });

    return { claim: serializeClaim(created), idempotentReplay: false };
  });
}

export async function listClaimsForActor(
  actor: { userId: string; role: UserRole },
  query: { status?: ClaimStatus; page: number; limit: number },
): Promise<ShipmentClaimListResponseDto> {
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const where: Prisma.ShipmentClaimWhereInput = {
    ...(isAdmin ? {} : { userId: actor.userId }),
    ...(query.status ? { status: query.status } : {}),
  };

  const skip = (query.page - 1) * query.limit;
  const [total, rows] = await Promise.all([
    prisma.shipmentClaim.count({ where }),
    prisma.shipmentClaim.findMany({
      where,
      include: {
        shipment: { select: { orderNumber: true, awbNumber: true } },
        carrier: { select: { code: true, name: true } },
        ...(isAdmin ? { user: { select: { name: true, email: true } } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: query.limit,
    }),
  ]);

  return {
    claims: rows.map(serializeClaim),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

interface LockedClaimRow {
  id: string;
  claim_number: string;
  shipment_id: string;
  user_id: string;
  reason: ClaimReason;
  declared_value_inr: Prisma.Decimal;
  claimed_amount_inr: Prisma.Decimal;
  liability_cap_inr: Prisma.Decimal;
  status: ClaimStatus;
}

/**
 * Adjudicates a claim under `SELECT ... FOR UPDATE`:
 * - `UNDER_REVIEW`: `SUBMITTED` -> `UNDER_REVIEW`
 * - `REJECT`: requires `adminNotes`, marks `REJECTED` (no wallet mutation)
 * - `APPROVE`: caps payout at `min(claimed, declared, liabilityCap)`, atomically credits wallet
 *   under `CLAIM_PAYOUT` (`claim-payout:<claimId>`), and marks `PAID`.
 */
export async function adjudicateClaim(
  actor: { userId: string; ipAddress?: string | null },
  claimId: string,
  input: z.infer<typeof adjudicateClaimSchema>,
): Promise<{ claim: ShipmentClaimDto }> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<LockedClaimRow[]>`
      SELECT id, claim_number, shipment_id, user_id, reason, declared_value_inr,
             claimed_amount_inr, liability_cap_inr, status
      FROM shipment_claims
      WHERE id = ${claimId}::uuid
      FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new ClaimError(404, 'CLAIM_NOT_FOUND', 'Claim not found');
    }
    const row = locked[0];

    if (row.status === 'PAID' || row.status === 'REJECTED') {
      throw new ClaimError(
        409,
        'CLAIM_ALREADY_FINALIZED',
        `Claim ${row.claim_number} is already finalized in ${row.status} status`,
      );
    }

    const now = new Date();
    const notes = input.adminNotes?.trim() || null;

    if (input.decision === 'UNDER_REVIEW') {
      if (row.status !== 'SUBMITTED') {
        throw new ClaimError(
          409,
          'INVALID_CLAIM_TRANSITION',
          `Cannot move claim from ${row.status} to UNDER_REVIEW`,
        );
      }

      const updated = await tx.shipmentClaim.update({
        where: { id: row.id },
        data: {
          status: 'UNDER_REVIEW',
          ...(notes ? { adminNotes: notes } : {}),
          reviewedBy: actor.userId,
          reviewedAt: now,
        },
        include: {
          shipment: { select: { orderNumber: true, awbNumber: true } },
          carrier: { select: { code: true, name: true } },
          user: { select: { name: true, email: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: actor.userId,
          entityType: 'SHIPMENT_CLAIM',
          entityId: row.id,
          action: 'UNDER_REVIEW',
          oldValueJson: { status: row.status },
          newValueJson: { status: 'UNDER_REVIEW', adminNotes: notes },
          ipAddress: actor.ipAddress ?? null,
        },
      });

      await tx.notification.create({
        data: {
          userId: row.user_id,
          type: 'CLAIM_UPDATE',
          title: `Claim Under Review — ${row.claim_number}`,
          message: `Your insurance claim ${row.claim_number} is now under review.${notes ? ` Notes: ${notes}` : ''}`,
          referenceId: row.claim_number,
        },
      });

      return { claim: serializeClaim(updated) };
    }

    if (input.decision === 'REJECT') {
      if (!notes || notes.length < 3) {
        throw new ClaimError(400, 'ADMIN_NOTES_REQUIRED', 'Admin notes are required when rejecting a claim');
      }

      const updated = await tx.shipmentClaim.update({
        where: { id: row.id },
        data: {
          status: 'REJECTED',
          adminNotes: notes,
          reviewedBy: actor.userId,
          reviewedAt: now,
        },
        include: {
          shipment: { select: { orderNumber: true, awbNumber: true } },
          carrier: { select: { code: true, name: true } },
          user: { select: { name: true, email: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: actor.userId,
          entityType: 'SHIPMENT_CLAIM',
          entityId: row.id,
          action: 'REJECT',
          oldValueJson: { status: row.status },
          newValueJson: { status: 'REJECTED', adminNotes: notes },
          ipAddress: actor.ipAddress ?? null,
        },
      });

      await tx.notification.create({
        data: {
          userId: row.user_id,
          type: 'CLAIM_UPDATE',
          title: `Claim Rejected — ${row.claim_number}`,
          message: `Your insurance claim ${row.claim_number} was rejected: ${notes}`,
          referenceId: row.claim_number,
        },
      });

      return { claim: serializeClaim(updated) };
    }

    // decision === 'APPROVE'
    const claimedPaise = toPaise(row.claimed_amount_inr);
    const declaredPaise = toPaise(row.declared_value_inr);
    const capPaise = toPaise(row.liability_cap_inr);
    const maxApprovedPaise = Math.min(claimedPaise, declaredPaise, capPaise);
    const approvedPaise =
      input.approvedAmountInr !== undefined ? toPaise(input.approvedAmountInr) : maxApprovedPaise;

    if (approvedPaise <= 0 || approvedPaise > maxApprovedPaise) {
      throw new ClaimError(
        400,
        'CLAIM_CAP_EXCEEDED',
        `Approved amount cannot exceed ₹${fromPaise(maxApprovedPaise)} (min of claimed, declared value, and carrier liability cap)`,
      );
    }

    await creditWallet({
      userId: row.user_id,
      amountInr: approvedPaise / 100,
      category: 'CLAIM_PAYOUT',
      idempotencyKey: `claim-payout:${row.id}`,
      referenceId: row.claim_number,
      tx,
    });

    const updated = await tx.shipmentClaim.update({
      where: { id: row.id },
      data: {
        status: 'PAID',
        approvedAmountInr: fromPaise(approvedPaise),
        ...(notes ? { adminNotes: notes } : {}),
        reviewedBy: actor.userId,
        reviewedAt: now,
        paidAt: now,
      },
      include: {
        shipment: { select: { orderNumber: true, awbNumber: true } },
        carrier: { select: { code: true, name: true } },
        user: { select: { name: true, email: true } },
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'SHIPMENT_CLAIM',
        entityId: row.id,
        action: 'APPROVE_AND_PAY',
        oldValueJson: { status: row.status },
        newValueJson: {
          status: 'PAID',
          approvedAmountInr: fromPaise(approvedPaise),
          adminNotes: notes,
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    await tx.notification.create({
      data: {
        userId: row.user_id,
        type: 'CLAIM_UPDATE',
        title: `Claim Approved & Paid — ${row.claim_number}`,
        message: `Claim ${row.claim_number} approved for ₹${fromPaise(approvedPaise)} and credited to your wallet.`,
        referenceId: row.claim_number,
      },
    });

    return { claim: serializeClaim(updated) };
  });
}
