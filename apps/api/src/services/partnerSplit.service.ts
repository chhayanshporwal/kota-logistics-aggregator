import { randomBytes } from 'crypto';
import {
  Prisma,
  type CanonicalStatus,
  type CarrierPayableStatus,
  type CarrierSettlementMode,
  type CheckoutPaymentFlow,
  type PartnerSplitStatus,
  type UserRole,
} from '@prisma/client';
import {
  ADMIN_SHIPMENT_WINDOWS,
  CARRIER_PAYABLE_STATUSES,
  CARRIER_SETTLEMENT_MODES,
  CHECKOUT_PAYMENT_FLOWS,
  type AdminCarrierPayableRollupDto,
  type AdminPartnerSplitDto,
  type AdminPartnerSplitsResponseDto,
  type CarrierSettlementBatchDto,
  type VendorPartnerSplitsResponseDto,
  type VendorPartnerSplitStatementDto,
} from '@mca/shared';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { serializeCsv } from '../utils/csv';
import { getWindowStartDate } from './analytics.service';
import { computeRtoChargeInr } from './tracking.service';
import { debitWallet, fromPaise, toPaise } from './wallet.service';

export class PartnerSplitError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PartnerSplitError';
  }
}

export interface FourWaySplitPaise {
  goodsAmountPaise: number;
  deliveryFeePaise: number;
  totalCollectedPaise: number;
  carrierSharePaise: number;
  gstReservePaise: number;
  mcaNetMarginPaise: number;
  vendorNetPayablePaise: number;
}

/**
 * Pure integer-paise 4-way split calculator guaranteeing:
 * `carrierSharePaise + gstReservePaise + mcaNetMarginPaise === deliveryFeePaise`.
 */
export function computeFourWaySplitPaise(params: {
  paymentFlow: CheckoutPaymentFlow;
  goodsAmountPaise: number;
  deliveryFeePaise: number;
  carrierCostPaise: number;
  codFeePaise: number;
  insuranceFeePaise: number;
  gstPaise: number;
}): FourWaySplitPaise {
  const goodsAmountPaise = Math.max(0, Math.round(params.goodsAmountPaise));
  const deliveryFeePaise = Math.max(0, Math.round(params.deliveryFeePaise));
  const carrierSharePaise =
    Math.max(0, Math.round(params.carrierCostPaise)) +
    Math.max(0, Math.round(params.codFeePaise)) +
    Math.max(0, Math.round(params.insuranceFeePaise));
  const gstReservePaise = Math.max(0, Math.round(params.gstPaise));
  const mcaNetMarginPaise = deliveryFeePaise - gstReservePaise - carrierSharePaise;

  const totalCollectedPaise =
    params.paymentFlow === 'VENDOR_WALLET'
      ? deliveryFeePaise
      : goodsAmountPaise + deliveryFeePaise;

  const vendorNetPayablePaise =
    params.paymentFlow === 'VENDOR_WALLET' ? 0 : goodsAmountPaise;

  return {
    goodsAmountPaise,
    deliveryFeePaise,
    totalCollectedPaise,
    carrierSharePaise,
    gstReservePaise,
    mcaNetMarginPaise,
    vendorNetPayablePaise,
  };
}

/**
 * Vendor-safe split statement serializer.
 * Strictly omits `carrierShareInr` and `mcaNetMarginInr`.
 */
export function serializeVendorSplitStatement(row: {
  id: string;
  shipmentId: string;
  paymentFlow: CheckoutPaymentFlow;
  splitStatus: PartnerSplitStatus;
  goodsAmountInr: Prisma.Decimal;
  deliveryFeeInr: Prisma.Decimal;
  totalCollectedInr: Prisma.Decimal;
  vendorNetPayableInr: Prisma.Decimal;
  rtoRecoveryChargedInr: Prisma.Decimal;
  pgVendorTransferRef: string | null;
  vendorSettledAt: Date | null;
  createdAt: Date;
  shipment: {
    externalOrderId: string | null;
    orderNumber: string;
    awbNumber: string | null;
    canonicalStatus?: CanonicalStatus;
  };
  carrier: {
    code: string;
    name: string;
  };
}): VendorPartnerSplitStatementDto {
  const isCancelled =
    row.splitStatus === 'CANCELLED_REFUNDED' || row.shipment.canonicalStatus === 'CANCELLED';

  return {
    id: row.id,
    shipmentId: row.shipmentId,
    externalOrderId: row.shipment.externalOrderId,
    orderNumber: row.shipment.orderNumber,
    awbNumber: row.shipment.awbNumber,
    carrierName: row.carrier.name,
    carrierCode: row.carrier.code,
    paymentFlow: row.paymentFlow,
    splitStatus: isCancelled ? 'CANCELLED_REFUNDED' : row.splitStatus,
    goodsAmountInr: fromPaise(toPaise(row.goodsAmountInr)),
    deliveryFeeInr: fromPaise(toPaise(row.deliveryFeeInr)),
    totalCollectedInr: fromPaise(toPaise(row.totalCollectedInr)),
    vendorNetPayableInr: isCancelled ? '0.00' : fromPaise(toPaise(row.vendorNetPayableInr)),
    rtoRecoveryChargedInr: fromPaise(toPaise(row.rtoRecoveryChargedInr)),
    pgVendorTransferRef: row.pgVendorTransferRef,
    vendorSettledAt: row.vendorSettledAt ? row.vendorSettledAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export const listVendorSplitsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export async function listVendorPartnerSplits(
  vendorUserId: string,
  query: { page: number; limit: number },
): Promise<VendorPartnerSplitsResponseDto> {
  const where: Prisma.PartnerPaymentSplitWhereInput = { vendorUserId };
  const skip = (query.page - 1) * query.limit;

  const [total, rows, allRowsForSummary] = await Promise.all([
    prisma.partnerPaymentSplit.count({ where }),
    prisma.partnerPaymentSplit.findMany({
      where,
      include: {
        shipment: {
          select: {
            externalOrderId: true,
            orderNumber: true,
            awbNumber: true,
            canonicalStatus: true,
          },
        },
        carrier: { select: { code: true, name: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: query.limit,
    }),
    prisma.partnerPaymentSplit.findMany({
      where,
      select: {
        paymentFlow: true,
        splitStatus: true,
        goodsAmountInr: true,
        deliveryFeeInr: true,
        vendorNetPayableInr: true,
        shipment: { select: { canonicalStatus: true } },
      },
    }),
  ]);

  let totalGoodsPaise = 0;
  let settledToVendorPaise = 0;
  let pendingCodVendorPaise = 0;
  let corporateWalletBilledPaise = 0;

  for (const r of allRowsForSummary) {
    if (r.splitStatus === 'CANCELLED_REFUNDED' || r.shipment.canonicalStatus === 'CANCELLED') {
      continue;
    }
    totalGoodsPaise += toPaise(r.goodsAmountInr);
    if (r.splitStatus === 'SETTLED_VIA_PG_SPLIT' || r.splitStatus === 'REMITTED') {
      settledToVendorPaise += toPaise(r.vendorNetPayableInr);
    }
    if (
      r.paymentFlow === 'COD_SPLIT' &&
      (r.splitStatus === 'PENDING_DELIVERY' || r.splitStatus === 'READY_FOR_REMITTANCE')
    ) {
      pendingCodVendorPaise += toPaise(r.vendorNetPayableInr);
    }
    if (r.paymentFlow === 'VENDOR_WALLET' && r.splitStatus === 'SETTLED_VIA_VENDOR_WALLET') {
      corporateWalletBilledPaise += toPaise(r.deliveryFeeInr);
    }
  }

  return {
    splits: rows.map(serializeVendorSplitStatement),
    summary: {
      totalGoodsValueInr: fromPaise(totalGoodsPaise),
      settledToVendorInr: fromPaise(settledToVendorPaise),
      pendingCodVendorInr: fromPaise(pendingCodVendorPaise),
      corporateWalletBilledInr: fromPaise(corporateWalletBilledPaise),
    },
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

// ── Admin 4-Way Split & Carrier Payable Ledger ─────────────────────────────

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

export const adminSplitsFilterSchema = z.object({
  carrierId: z.preprocess(emptyToUndefined, z.string().uuid('Invalid carrierId').optional()),
  vendorId: z.preprocess(emptyToUndefined, z.string().uuid('Invalid vendorId').optional()),
  paymentFlow: z.preprocess(emptyToUndefined, z.enum(CHECKOUT_PAYMENT_FLOWS).optional()),
  carrierPayableStatus: z.preprocess(
    emptyToUndefined,
    z.enum(CARRIER_PAYABLE_STATUSES).optional(),
  ),
  window: z.preprocess(emptyToUndefined, z.enum(ADMIN_SHIPMENT_WINDOWS).default('all')),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type AdminSplitsFilterInput = z.infer<typeof adminSplitsFilterSchema>;

export const createCarrierSettlementBatchSchema = z.object({
  carrierId: z.string().uuid('Valid carrierId is required'),
  settlementMode: z.enum(CARRIER_SETTLEMENT_MODES),
  paymentReference: z.string().trim().min(2, 'Payment reference / UTR is required').max(120),
});

function buildAdminSplitsWhere(
  filters: Omit<AdminSplitsFilterInput, 'page' | 'limit'>,
): Prisma.PartnerPaymentSplitWhereInput {
  const where: Prisma.PartnerPaymentSplitWhereInput = {};
  if (filters.carrierId) where.carrierId = filters.carrierId;
  if (filters.vendorId) where.vendorUserId = filters.vendorId;
  if (filters.paymentFlow) where.paymentFlow = filters.paymentFlow;
  if (filters.carrierPayableStatus) where.carrierPayableStatus = filters.carrierPayableStatus;
  if (filters.window && filters.window !== 'all') {
    where.createdAt = { gte: getWindowStartDate(filters.window) };
  }
  return where;
}

function serializeAdminSplit(row: {
  id: string;
  shipmentId: string;
  vendorUserId: string;
  carrierId: string;
  paymentFlow: CheckoutPaymentFlow;
  splitStatus: PartnerSplitStatus;
  carrierPayableStatus: CarrierPayableStatus;
  goodsAmountInr: Prisma.Decimal;
  deliveryFeeInr: Prisma.Decimal;
  totalCollectedInr: Prisma.Decimal;
  carrierShareInr: Prisma.Decimal;
  gstReserveInr: Prisma.Decimal;
  mcaNetMarginInr: Prisma.Decimal;
  vendorNetPayableInr: Prisma.Decimal;
  rtoRecoveryChargedInr: Prisma.Decimal;
  pgPaymentId: string | null;
  pgVendorTransferRef: string | null;
  pgPlatformTransferRef: string | null;
  carrierSettlementRef: string | null;
  vendorSettledAt: Date | null;
  carrierSettledAt: Date | null;
  createdAt: Date;
  shipment: {
    orderNumber: string;
    awbNumber: string | null;
    externalOrderId: string | null;
    canonicalStatus?: CanonicalStatus;
  };
  vendor: { name: string; vendorProfile: { businessName: string } | null };
  carrier: { code: string; name: string };
}): AdminPartnerSplitDto {
  const isCancelled =
    row.splitStatus === 'CANCELLED_REFUNDED' ||
    row.carrierPayableStatus === 'REVERSED' ||
    row.shipment.canonicalStatus === 'CANCELLED';

  return {
    id: row.id,
    shipmentId: row.shipmentId,
    orderNumber: row.shipment.orderNumber,
    awbNumber: row.shipment.awbNumber,
    externalOrderId: row.shipment.externalOrderId,
    vendorId: row.vendorUserId,
    vendorName: row.vendor.name,
    businessName: row.vendor.vendorProfile?.businessName ?? null,
    carrierId: row.carrierId,
    carrierCode: row.carrier.code,
    carrierName: row.carrier.name,
    paymentFlow: row.paymentFlow,
    splitStatus: isCancelled ? 'CANCELLED_REFUNDED' : row.splitStatus,
    carrierPayableStatus: isCancelled ? 'REVERSED' : row.carrierPayableStatus,
    goodsAmountInr: fromPaise(toPaise(row.goodsAmountInr)),
    deliveryFeeInr: fromPaise(toPaise(row.deliveryFeeInr)),
    totalCollectedInr: fromPaise(toPaise(row.totalCollectedInr)),
    carrierShareInr: fromPaise(toPaise(row.carrierShareInr)),
    gstReserveInr: fromPaise(toPaise(row.gstReserveInr)),
    mcaNetMarginInr: fromPaise(toPaise(row.mcaNetMarginInr)),
    vendorNetPayableInr: isCancelled ? '0.00' : fromPaise(toPaise(row.vendorNetPayableInr)),
    rtoRecoveryChargedInr: fromPaise(toPaise(row.rtoRecoveryChargedInr)),
    pgPaymentId: row.pgPaymentId,
    pgVendorTransferRef: row.pgVendorTransferRef,
    pgPlatformTransferRef: row.pgPlatformTransferRef,
    carrierSettlementRef: row.carrierSettlementRef,
    vendorSettledAt: row.vendorSettledAt ? row.vendorSettledAt.toISOString() : null,
    carrierSettledAt: row.carrierSettledAt ? row.carrierSettledAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function serializeCarrierSettlementBatch(row: {
  id: string;
  batchCode: string;
  carrierId: string;
  settlementMode: CarrierSettlementMode;
  shipmentCount: number;
  totalCarrierPayableInr: Prisma.Decimal;
  paymentReference: string;
  settledAt: Date;
  createdAt: Date;
  carrier: { code: string; name: string };
}): CarrierSettlementBatchDto {
  return {
    id: row.id,
    batchCode: row.batchCode,
    carrierId: row.carrierId,
    carrierCode: row.carrier.code,
    carrierName: row.carrier.name,
    settlementMode: row.settlementMode,
    shipmentCount: row.shipmentCount,
    totalCarrierPayableInr: fromPaise(toPaise(row.totalCarrierPayableInr)),
    paymentReference: row.paymentReference,
    settledAt: row.settledAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listAdminPartnerSplits(
  filters: AdminSplitsFilterInput,
): Promise<AdminPartnerSplitsResponseDto> {
  const where = buildAdminSplitsWhere(filters);
  const skip = (filters.page - 1) * filters.limit;

  const [total, rows, allMatching, rollupRows, batchRows] = await Promise.all([
    prisma.partnerPaymentSplit.count({ where }),
    prisma.partnerPaymentSplit.findMany({
      where,
      include: {
        shipment: {
          select: {
            orderNumber: true,
            awbNumber: true,
            externalOrderId: true,
            canonicalStatus: true,
          },
        },
        vendor: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
        carrier: { select: { code: true, name: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: filters.limit,
    }),
    prisma.partnerPaymentSplit.findMany({
      where,
      select: {
        splitStatus: true,
        carrierPayableStatus: true,
        totalCollectedInr: true,
        vendorNetPayableInr: true,
        carrierShareInr: true,
        gstReserveInr: true,
        mcaNetMarginInr: true,
        shipment: { select: { canonicalStatus: true } },
      },
    }),
    prisma.partnerPaymentSplit.findMany({
      where: {
        splitStatus: { not: 'CANCELLED_REFUNDED' },
        carrierPayableStatus: { in: ['ACCRUED', 'NETTED_BY_CARRIER', 'SETTLED_TO_CARRIER'] },
        shipment: { canonicalStatus: { not: 'CANCELLED' } },
      },
      include: { carrier: { select: { id: true, code: true, name: true } } },
    }),
    prisma.carrierSettlementBatch.findMany({
      include: { carrier: { select: { code: true, name: true } } },
      orderBy: [{ settledAt: 'desc' }, { id: 'desc' }],
      take: 15,
    }),
  ]);

  let totalCollectedPaise = 0;
  let totalVendorSharePaise = 0;
  let totalCarrierAccruedPaise = 0;
  let totalCarrierSettledPaise = 0;
  let totalGstReservePaise = 0;
  let totalMcaMarginPaise = 0;
  let cancelledCount = 0;

  for (const r of allMatching) {
    const isCancelled =
      r.splitStatus === 'CANCELLED_REFUNDED' ||
      r.carrierPayableStatus === 'REVERSED' ||
      r.shipment.canonicalStatus === 'CANCELLED';

    if (isCancelled) {
      cancelledCount += 1;
      continue;
    }

    totalCollectedPaise += toPaise(r.totalCollectedInr);
    totalVendorSharePaise += toPaise(r.vendorNetPayableInr);
    totalGstReservePaise += toPaise(r.gstReserveInr);
    totalMcaMarginPaise += toPaise(r.mcaNetMarginInr);

    if (r.carrierPayableStatus === 'ACCRUED') {
      totalCarrierAccruedPaise += toPaise(r.carrierShareInr);
    } else if (
      r.carrierPayableStatus === 'SETTLED_TO_CARRIER' ||
      r.carrierPayableStatus === 'NETTED_BY_CARRIER'
    ) {
      totalCarrierSettledPaise += toPaise(r.carrierShareInr);
    }
  }

  const rollupMap = new Map<
    string,
    {
      carrierId: string;
      carrierCode: string;
      carrierName: string;
      accruedCount: number;
      accruedPaise: number;
      settledCount: number;
      settledPaise: number;
    }
  >();

  for (const r of rollupRows) {
    let entry = rollupMap.get(r.carrierId);
    if (!entry) {
      entry = {
        carrierId: r.carrierId,
        carrierCode: r.carrier.code,
        carrierName: r.carrier.name,
        accruedCount: 0,
        accruedPaise: 0,
        settledCount: 0,
        settledPaise: 0,
      };
      rollupMap.set(r.carrierId, entry);
    }
    const sharePaise = toPaise(r.carrierShareInr);
    if (r.carrierPayableStatus === 'ACCRUED') {
      entry.accruedCount += 1;
      entry.accruedPaise += sharePaise;
    } else {
      entry.settledCount += 1;
      entry.settledPaise += sharePaise;
    }
  }

  const carrierRollups: AdminCarrierPayableRollupDto[] = Array.from(rollupMap.values())
    .sort((a, b) => b.accruedPaise - a.accruedPaise || a.carrierName.localeCompare(b.carrierName))
    .map((e) => ({
      carrierId: e.carrierId,
      carrierCode: e.carrierCode,
      carrierName: e.carrierName,
      accruedCount: e.accruedCount,
      accruedPayableInr: fromPaise(e.accruedPaise),
      settledCount: e.settledCount,
      settledPayableInr: fromPaise(e.settledPaise),
    }));

  return {
    splits: rows.map(serializeAdminSplit),
    summary: {
      totalCollectedInr: fromPaise(totalCollectedPaise),
      totalVendorShareInr: fromPaise(totalVendorSharePaise),
      totalCarrierPayableAccruedInr: fromPaise(totalCarrierAccruedPaise),
      totalCarrierSettledInr: fromPaise(totalCarrierSettledPaise),
      totalGstReserveInr: fromPaise(totalGstReservePaise),
      totalMcaNetMarginInr: fromPaise(totalMcaMarginPaise),
      cancelledCount,
    },
    carrierRollups,
    recentBatches: batchRows.map(serializeCarrierSettlementBatch),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / filters.limit),
    },
  };
}

function generateCarrierBatchCode(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = randomBytes(3).toString('hex').toUpperCase();
  return `CSB-${datePart}-${randPart}`;
}

export async function createCarrierSettlementBatch(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  idempotencyKey: string,
  input: z.infer<typeof createCarrierSettlementBatchSchema>,
): Promise<{ batch: CarrierSettlementBatchDto; idempotentReplay: boolean }> {
  const key = idempotencyKey.trim();
  if (!key) {
    throw new PartnerSplitError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required');
  }

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`carrier_batch:${key}`}))`;

    const existingAudit = await tx.auditLog.findFirst({
      where: {
        entityType: 'CARRIER_SETTLEMENT_IDEMPOTENCY',
        entityId: key,
      },
    });

    if (existingAudit) {
      const meta = existingAudit.newValueJson as {
        batchId: string;
        carrierId: string;
        settlementMode: CarrierSettlementMode;
        paymentReference: string;
      };
      if (
        meta.carrierId !== input.carrierId ||
        meta.settlementMode !== input.settlementMode ||
        meta.paymentReference !== input.paymentReference.trim()
      ) {
        throw new PartnerSplitError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key already used for a different carrier settlement payload',
        );
      }
      const existingBatch = await tx.carrierSettlementBatch.findUniqueOrThrow({
        where: { id: meta.batchId },
        include: { carrier: { select: { code: true, name: true } } },
      });
      return {
        batch: serializeCarrierSettlementBatch(existingBatch),
        idempotentReplay: true,
      };
    }

    const carrier = await tx.carrier.findUnique({
      where: { id: input.carrierId },
      select: { id: true, code: true, name: true },
    });
    if (!carrier) {
      throw new PartnerSplitError(404, 'CARRIER_NOT_FOUND', 'Carrier not found');
    }

    const accruedRows = await tx.$queryRaw<
      Array<{ id: string; carrier_share_inr: Prisma.Decimal }>
    >`
      SELECT pps.id, pps.carrier_share_inr
      FROM partner_payment_splits pps
      INNER JOIN shipments s ON s.id = pps.shipment_id
      WHERE pps.carrier_id = ${input.carrierId}::uuid
        AND pps.carrier_payable_status = 'ACCRUED'
        AND pps.split_status <> 'CANCELLED_REFUNDED'
        AND s.canonical_status <> 'CANCELLED'
      ORDER BY pps.id
      FOR UPDATE OF pps
    `;

    if (accruedRows.length === 0) {
      throw new PartnerSplitError(
        409,
        'NO_ACCRUED_CARRIER_PAYABLES',
        `No ACCRUED carrier payables remain for ${carrier.name}`,
      );
    }

    const totalPayablePaise = accruedRows.reduce(
      (sum, row) => sum + toPaise(row.carrier_share_inr),
      0,
    );
    const now = new Date();
    const targetPayableStatus: CarrierPayableStatus =
      input.settlementMode === 'COD_NETTED' ? 'NETTED_BY_CARRIER' : 'SETTLED_TO_CARRIER';
    const ref = input.paymentReference.trim();

    const batch = await tx.carrierSettlementBatch.create({
      data: {
        batchCode: generateCarrierBatchCode(),
        carrierId: input.carrierId,
        settlementMode: input.settlementMode,
        shipmentCount: accruedRows.length,
        totalCarrierPayableInr: fromPaise(totalPayablePaise),
        paymentReference: ref,
        settledByAdminId: actor.userId,
        settledAt: now,
      },
      include: { carrier: { select: { code: true, name: true } } },
    });

    const splitIds = accruedRows.map((r) => r.id);
    await tx.partnerPaymentSplit.updateMany({
      where: { id: { in: splitIds } },
      data: {
        carrierPayableStatus: targetPayableStatus,
        carrierSettledAt: now,
        carrierSettlementRef: ref,
        carrierSettlementBatchId: batch.id,
      },
    });

    await tx.auditLog.createMany({
      data: [
        {
          actorId: actor.userId,
          entityType: 'CARRIER_SETTLEMENT_BATCH',
          entityId: batch.id,
          action: 'SETTLE_CARRIER_BATCH',
          newValueJson: {
            batchCode: batch.batchCode,
            carrierId: carrier.id,
            carrierCode: carrier.code,
            settlementMode: input.settlementMode,
            shipmentCount: accruedRows.length,
            totalCarrierPayableInr: fromPaise(totalPayablePaise),
            paymentReference: ref,
          },
          ipAddress: actor.ipAddress ?? null,
        },
        {
          actorId: actor.userId,
          entityType: 'CARRIER_SETTLEMENT_IDEMPOTENCY',
          entityId: key,
          action: 'IDEMPOTENCY_RECORD',
          newValueJson: {
            batchId: batch.id,
            carrierId: input.carrierId,
            settlementMode: input.settlementMode,
            paymentReference: ref,
          },
          ipAddress: actor.ipAddress ?? null,
        },
      ],
    });

    return {
      batch: serializeCarrierSettlementBatch(batch),
      idempotentReplay: false,
    };
  });
}

export async function exportAdminPartnerSplitsCsv(
  filters: Omit<AdminSplitsFilterInput, 'page' | 'limit'>,
): Promise<string> {
  const where = buildAdminSplitsWhere(filters);
  const rows = await prisma.partnerPaymentSplit.findMany({
    where,
    include: {
      shipment: {
        select: {
          orderNumber: true,
          awbNumber: true,
          externalOrderId: true,
          canonicalStatus: true,
        },
      },
      vendor: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
      carrier: { select: { code: true, name: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 5000,
  });

  const headers = [
    'Split ID',
    'Order Number',
    'AWB Number',
    'External Order ID',
    'Vendor Business',
    'Carrier',
    'Payment Flow',
    'Split Status',
    'Carrier Payable Status',
    'Goods Amount (INR)',
    'Delivery Fee Incl GST (INR)',
    'Total Collected (INR)',
    'Vendor Net Share (INR)',
    'Carrier Share (INR)',
    'GST Tax Reserve SAC 996812 (INR)',
    'MCA Net Margin (INR)',
    'RTO Recovery Charged (INR)',
    'PG Payment ID',
    'PG Vendor Transfer Ref',
    'Carrier Settlement Ref',
    'Created At',
  ];

  const dataRows = rows.map((r) => {
    const isCancelled =
      r.splitStatus === 'CANCELLED_REFUNDED' ||
      r.carrierPayableStatus === 'REVERSED' ||
      r.shipment.canonicalStatus === 'CANCELLED';

    return [
      r.id,
      r.shipment.orderNumber,
      r.shipment.awbNumber ?? '',
      r.shipment.externalOrderId ?? '',
      r.vendor.vendorProfile?.businessName ?? r.vendor.name,
      `${r.carrier.name} (${r.carrier.code})`,
      r.paymentFlow,
      isCancelled ? 'CANCELLED_REFUNDED' : r.splitStatus,
      isCancelled ? 'REVERSED' : r.carrierPayableStatus,
      fromPaise(toPaise(r.goodsAmountInr)),
      fromPaise(toPaise(r.deliveryFeeInr)),
      fromPaise(toPaise(r.totalCollectedInr)),
      isCancelled ? '0.00' : fromPaise(toPaise(r.vendorNetPayableInr)),
      fromPaise(toPaise(r.carrierShareInr)),
      fromPaise(toPaise(r.gstReserveInr)),
      fromPaise(toPaise(r.mcaNetMarginInr)),
      fromPaise(toPaise(r.rtoRecoveryChargedInr)),
      r.pgPaymentId ?? '',
      r.pgVendorTransferRef ?? '',
      r.carrierSettlementRef ?? '',
      r.createdAt.toISOString(),
    ];
  });

  return serializeCsv(headers, dataRows);
}

// ── Atomic Lifecycle Hooks (COD Delivery, COD RTO, Cancellation) ──────────

export async function handlePartnerSplitOnDelivery(
  tx: Prisma.TransactionClient,
  shipmentId: string,
): Promise<{ vendorUserId: string; shipmentId: string; orderNumber: string; splitStatus: string } | null> {
  const split = await tx.partnerPaymentSplit.findUnique({
    where: { shipmentId },
    include: { shipment: { select: { orderNumber: true } } },
  });
  if (!split) return null;

  if (split.paymentFlow === 'COD_SPLIT' && split.splitStatus === 'PENDING_DELIVERY') {
    await tx.partnerPaymentSplit.update({
      where: { id: split.id },
      data: { splitStatus: 'READY_FOR_REMITTANCE' },
    });
    return {
      vendorUserId: split.vendorUserId,
      shipmentId,
      orderNumber: split.shipment.orderNumber,
      splitStatus: 'READY_FOR_REMITTANCE',
    };
  }
  return null;
}

export async function handlePartnerSplitOnRto(
  tx: Prisma.TransactionClient,
  params: {
    shipmentId: string;
    orderNumber: string;
    userId: string;
    awbNumber: string | null;
    customerPriceInr: Prisma.Decimal | string | number;
    codFeeInr: Prisma.Decimal | string | number | null;
    rtoChargePct: Prisma.Decimal | string | number;
  },
): Promise<{
  handledCodSplit: boolean;
  recoveryInr: string | null;
  vendorUserId: string;
  justCharged: boolean;
} | null> {
  const split = await tx.partnerPaymentSplit.findUnique({
    where: { shipmentId: params.shipmentId },
  });
  if (!split || split.paymentFlow !== 'COD_SPLIT') {
    return null;
  }

  if (split.splitStatus === 'RTO_CHARGED') {
    return {
      handledCodSplit: true,
      recoveryInr: fromPaise(toPaise(split.rtoRecoveryChargedInr)),
      vendorUserId: split.vendorUserId,
      justCharged: false,
    };
  }

  const forwardDeliveryPaise = toPaise(split.deliveryFeeInr);
  const rtoChargeInr = computeRtoChargeInr(
    params.customerPriceInr,
    params.codFeeInr,
    params.rtoChargePct,
  );
  const rtoChargePaise = Math.round(rtoChargeInr * 100);
  const totalRecoveryPaise = forwardDeliveryPaise + rtoChargePaise;

  const updated = await tx.partnerPaymentSplit.update({
    where: { id: split.id },
    data: {
      splitStatus: 'RTO_CHARGED',
      vendorNetPayableInr: '0.00',
      rtoRecoveryChargedInr: fromPaise(totalRecoveryPaise),
    },
  });

  if (totalRecoveryPaise > 0) {
    const debitRes = await debitWallet({
      userId: params.userId,
      amountInr: totalRecoveryPaise / 100,
      category: 'RTO_CHARGE',
      idempotencyKey: `rto-cod-split:${params.shipmentId}`,
      referenceId: params.orderNumber,
      allowNegative: true,
      tx,
    });

    if (!debitRes.idempotentReplay) {
      await tx.notification.create({
        data: {
          userId: params.userId,
          type: 'RTO_CHARGED',
          title: `COD Split RTO Recovery — ${params.orderNumber}`,
          message: `COD Split parcel ${params.awbNumber ?? params.orderNumber} entered RTO. Uncollected forward freight (₹${fromPaise(forwardDeliveryPaise)}) + RTO fee (₹${fromPaise(rtoChargePaise)}) = ₹${fromPaise(totalRecoveryPaise)} debited to wallet.`,
          referenceId: params.orderNumber,
        },
      });
    }
  }

  await tx.auditLog.create({
    data: {
      actorId: 'SYSTEM_TRACKING',
      entityType: 'PARTNER_PAYMENT_SPLIT',
      entityId: updated.id,
      action: 'COD_SPLIT_RTO_CHARGED',
      newValueJson: {
        shipmentId: params.shipmentId,
        orderNumber: params.orderNumber,
        forwardDeliveryInr: fromPaise(forwardDeliveryPaise),
        rtoChargeInr: fromPaise(rtoChargePaise),
        totalRecoveryInr: fromPaise(totalRecoveryPaise),
      },
    },
  });

  return {
    handledCodSplit: true,
    recoveryInr: fromPaise(totalRecoveryPaise),
    vendorUserId: split.vendorUserId,
    justCharged: true,
  };
}

export interface ReversePartnerSplitResult {
  hasSplit: boolean;
  paymentFlow: CheckoutPaymentFlow | null;
  pgRefundRef: string | null;
}

/**
 * Atomically locks and reverses any `PartnerPaymentSplit` tied to a cancelled shipment
 * (`CANCELLED_REFUNDED` + `REVERSED`), blocking cancellation if already remitted or paid to carrier.
 */
export async function reversePartnerSplitOnCancel(
  tx: Prisma.TransactionClient,
  shipment: { id: string; orderNumber: string },
  reason: string,
  actorId = 'SYSTEM_CANCEL',
): Promise<ReversePartnerSplitResult> {
  const locked = await tx.$queryRaw<
    Array<{
      id: string;
      payment_flow: CheckoutPaymentFlow;
      split_status: PartnerSplitStatus;
      carrier_payable_status: CarrierPayableStatus;
      checkout_session_id: string | null;
      total_collected_inr: Prisma.Decimal;
    }>
  >`
    SELECT id, payment_flow, split_status, carrier_payable_status, checkout_session_id, total_collected_inr
    FROM partner_payment_splits
    WHERE shipment_id = ${shipment.id}::uuid
    FOR UPDATE
  `;

  if (locked.length === 0) {
    return { hasSplit: false, paymentFlow: null, pgRefundRef: null };
  }

  const row = locked[0];
  if (row.carrier_payable_status === 'SETTLED_TO_CARRIER' || row.split_status === 'REMITTED') {
    throw new PartnerSplitError(
      409,
      'SPLIT_ALREADY_SETTLED',
      `Cannot cancel ${shipment.orderNumber}: settlement/carrier payable was already financially settled`,
    );
  }

  const pgRefundRef =
    row.payment_flow === 'PREPAID_SPLIT'
      ? `rfnd_split_${shipment.id.replace(/-/g, '').slice(0, 12)}`
      : null;

  await tx.partnerPaymentSplit.update({
    where: { id: row.id },
    data: {
      splitStatus: 'CANCELLED_REFUNDED',
      carrierPayableStatus: 'REVERSED',
      vendorNetPayableInr: '0.00',
      ...(pgRefundRef ? { carrierSettlementRef: pgRefundRef } : {}),
    },
  });

  if (row.checkout_session_id) {
    await tx.partnerCheckoutSession.updateMany({
      where: {
        id: row.checkout_session_id,
        status: 'OPEN',
      },
      data: { status: 'CANCELLED' },
    });
  }

  await tx.auditLog.create({
    data: {
      actorId,
      entityType: 'PARTNER_PAYMENT_SPLIT',
      entityId: row.id,
      action: 'PARTNER_SPLIT_CANCELLED_REVERSED',
      oldValueJson: {
        splitStatus: row.split_status,
        carrierPayableStatus: row.carrier_payable_status,
      },
      newValueJson: {
        shipmentId: shipment.id,
        orderNumber: shipment.orderNumber,
        paymentFlow: row.payment_flow,
        splitStatus: 'CANCELLED_REFUNDED',
        carrierPayableStatus: 'REVERSED',
        totalCollectedInr: fromPaise(toPaise(row.total_collected_inr)),
        reason,
        ...(pgRefundRef ? { pgRefundRef } : {}),
      },
    },
  });

  return {
    hasSplit: true,
    paymentFlow: row.payment_flow,
    pgRefundRef,
  };
}
