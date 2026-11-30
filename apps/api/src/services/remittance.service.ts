import { randomBytes } from 'crypto';
import {
  Prisma,
  type CodRemittance,
  type PayoutMethod,
  type RemittanceStatus,
  type UserRole,
} from '@prisma/client';
import {
  PAYOUT_METHODS,
  REMITTANCE_STATUSES,
  type CarrierCodSettlementImportResultDto,
  type CodRemittanceDto,
  type CodRemittanceListResponseDto,
  type CodRemittancePreviewDto,
} from '@mca/shared';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { decrypt } from '../utils/crypto';
import { parseCsvRecords, serializeCsv } from '../utils/csv';
import { creditWallet, fromPaise, toPaise } from './wallet.service';

export class RemittanceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RemittanceError';
  }
}

export const settlementRowSchema = z.object({
  awbNumber: z.string().trim().min(2, 'awbNumber is required').max(100),
  settledAmountInr: z.coerce.number().finite().nonnegative('settledAmountInr must be >= 0'),
  settlementRef: z.string().trim().min(1, 'settlementRef is required').max(120),
  settledAt: z
    .string()
    .trim()
    .refine((v) => !Number.isNaN(new Date(v).getTime()), 'settledAt must be a valid ISO date'),
});

export const importSettlementJsonSchema = z.object({
  settlements: z.array(settlementRowSchema).min(1, 'At least one settlement row is required').max(2000),
});

export const createRemittanceSchema = z.object({
  vendorUserId: z.string().uuid('Valid vendorUserId is required'),
  shipmentIds: z.array(z.string().uuid('Each shipmentId must be a valid UUID')).min(1).max(1000).optional(),
  notes: z.string().trim().max(500).optional(),
});

export const settleRemittanceSchema = z
  .object({
    payoutMethod: z.enum(PAYOUT_METHODS),
    utrNumber: z.string().trim().max(100).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .refine(
    (d) => d.payoutMethod !== 'BANK_NEFT' || Boolean(d.utrNumber && d.utrNumber.trim().length > 0),
    {
      message: 'utrNumber is required when settling via BANK_NEFT',
      path: ['utrNumber'],
    },
  );

export const listRemittancesQuerySchema = z.object({
  status: z.enum(REMITTANCE_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

type RemittanceWithVendorAndCount = CodRemittance & {
  vendor: {
    name: string;
    vendorProfile: { businessName: string } | null;
  };
  _count: { shipments: number };
};

export function serializeRemittance(row: RemittanceWithVendorAndCount): CodRemittanceDto {
  return {
    id: row.id,
    vendorId: row.vendorId,
    vendorName: row.vendor.name,
    businessName: row.vendor.vendorProfile?.businessName ?? null,
    batchCode: row.batchCode,
    totalCodInr: fromPaise(toPaise(row.totalCodInr)),
    deductionsInr: fromPaise(toPaise(row.deductionsInr)),
    netPayableInr: fromPaise(toPaise(row.netPayableInr)),
    deductionsJson: (row.deductionsJson as Record<string, string> | null) ?? null,
    payoutMethod: row.payoutMethod,
    status: row.status,
    utrNumber: row.utrNumber,
    notes: row.notes,
    shipmentCount: row._count.shipments,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function generateBatchCode(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = randomBytes(3).toString('hex').toUpperCase();
  return `REM-${datePart}-${randPart}`;
}

function maskAccountNumber(encrypted: string | null | undefined): string | null {
  if (!encrypted) return null;
  try {
    const plain = decrypt(encrypted, env.encryptionKey);
    if (plain.length <= 4) return 'XXXX';
    return `XXXX${plain.slice(-4)}`;
  } catch {
    return null;
  }
}

export function parseCarrierSettlementCsv(csvText: string): z.infer<typeof settlementRowSchema>[] {
  const { headers, records } = parseCsvRecords(csvText);
  if (headers.length === 0 || records.length === 0) {
    throw new RemittanceError(400, 'EMPTY_CSV', 'Settlement CSV has no data rows');
  }

  const normalizedMap = new Map<string, string>();
  for (const h of headers) {
    normalizedMap.set(h.toLowerCase().replace(/[^a-z0-9]/g, ''), h);
  }

  const colAwb = normalizedMap.get('awbnumber') ?? normalizedMap.get('awb');
  const colAmt = normalizedMap.get('settledamountinr') ?? normalizedMap.get('settledamount');
  const colRef = normalizedMap.get('settlementref') ?? normalizedMap.get('ref');
  const colAt = normalizedMap.get('settledat') ?? normalizedMap.get('date');

  if (!colAwb || !colAmt || !colRef || !colAt) {
    throw new RemittanceError(
      400,
      'INVALID_CSV_HEADERS',
      'CSV must include columns: awbNumber, settledAmountInr, settlementRef, settledAt',
    );
  }

  const parsedRows: z.infer<typeof settlementRowSchema>[] = [];
  for (const rec of records) {
    const parsed = settlementRowSchema.safeParse({
      awbNumber: rec.data[colAwb],
      settledAmountInr: rec.data[colAmt],
      settlementRef: rec.data[colRef],
      settledAt: rec.data[colAt],
    });
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      throw new RemittanceError(
        400,
        'INVALID_CSV_ROW',
        `Row ${rec.rowNumber}: ${firstIssue?.message ?? 'Invalid settlement data'}`,
      );
    }
    parsedRows.push(parsed.data);
  }
  return parsedRows;
}

/**
 * Matches carrier COD settlement records against COD shipments (`FOR UPDATE`),
 * records settled amounts/refs, and reports unmatched AWBs + amount variances.
 */
export async function importCarrierCodSettlement(
  actor: { userId: string; ipAddress?: string | null },
  rows: z.infer<typeof settlementRowSchema>[],
): Promise<CarrierCodSettlementImportResultDto> {
  if (rows.length === 0) {
    throw new RemittanceError(400, 'EMPTY_SETTLEMENT', 'At least one settlement row is required');
  }

  const sorted = [...rows].sort((a, b) => a.awbNumber.localeCompare(b.awbNumber));

  return prisma.$transaction(async (tx) => {
    let matchedCount = 0;
    const unmatchedAwbs: string[] = [];
    const variances: CarrierCodSettlementImportResultDto['variances'] = [];

    for (const row of sorted) {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          awb_number: string | null;
          payment_mode: string;
          cod_amount: Prisma.Decimal | null;
        }>
      >`
        SELECT id, awb_number, payment_mode, cod_amount
        FROM shipments
        WHERE awb_number = ${row.awbNumber}
        FOR UPDATE
      `;

      if (locked.length === 0 || locked[0].payment_mode !== 'COD') {
        unmatchedAwbs.push(row.awbNumber);
        continue;
      }

      const ship = locked[0];
      const settledPaise = toPaise(row.settledAmountInr);
      const expectedPaise = ship.cod_amount ? toPaise(ship.cod_amount) : 0;

      await tx.shipment.update({
        where: { id: ship.id },
        data: {
          carrierCodSettledInr: fromPaise(settledPaise),
          carrierCodSettledAt: new Date(row.settledAt),
          carrierCodRef: row.settlementRef,
        },
      });

      await tx.partnerPaymentSplit.updateMany({
        where: {
          shipmentId: ship.id,
          paymentFlow: 'COD_SPLIT',
          carrierPayableStatus: 'ACCRUED',
        },
        data: {
          carrierPayableStatus: 'NETTED_BY_CARRIER',
          carrierSettledAt: new Date(row.settledAt),
          carrierSettlementRef: row.settlementRef,
        },
      });

      matchedCount += 1;
      if (settledPaise !== expectedPaise) {
        variances.push({
          awbNumber: row.awbNumber,
          expectedCodInr: fromPaise(expectedPaise),
          settledInr: fromPaise(settledPaise),
          diffInr: fromPaise(settledPaise - expectedPaise),
        });
      }
    }

    if (matchedCount > 0) {
      await tx.auditLog.create({
        data: {
          actorId: actor.userId,
          entityType: 'CARRIER_COD_SETTLEMENT',
          entityId: sorted[0].settlementRef,
          action: 'IMPORT',
          newValueJson: {
            matchedCount,
            unmatchedCount: unmatchedAwbs.length,
            varianceCount: variances.length,
          },
          ipAddress: actor.ipAddress ?? null,
        },
      });
    }

    return { matchedCount, unmatchedAwbs, variances };
  });
}

/**
 * Groups all unremitted `DELIVERED` + `COD` shipments by vendor, computing settled
 * negative wallet dues (`min(totalCod, max(0, -balance))` — never unsettled holds).
 */
export async function previewEligibleCodRemittances(): Promise<CodRemittancePreviewDto[]> {
  const shipments = await prisma.shipment.findMany({
    where: {
      paymentMode: 'COD',
      canonicalStatus: 'DELIVERED',
      codRemittanceId: null,
    },
    include: {
      carrier: { select: { code: true } },
      partnerPaymentSplit: {
        select: { paymentFlow: true, vendorNetPayableInr: true },
      },
      user: {
        select: {
          id: true,
          name: true,
          wallet: { select: { balanceInr: true } },
          vendorProfile: {
            select: { businessName: true, bankAccountEnc: true, ifsc: true },
          },
        },
      },
    },
    orderBy: [{ userId: 'asc' }, { createdAt: 'asc' }],
  });

  const groups = new Map<
    string,
    {
      vendorId: string;
      vendorName: string;
      businessName: string | null;
      walletBalancePaise: number;
      maskedBankAccount: string | null;
      ifscCode: string | null;
      totalCodPaise: number;
      carrierSettledCount: number;
      carrierSettledPaise: number;
      shipments: CodRemittancePreviewDto['shipments'];
    }
  >();

  for (const s of shipments) {
    const codPaise =
      s.partnerPaymentSplit?.paymentFlow === 'COD_SPLIT'
        ? toPaise(s.partnerPaymentSplit.vendorNetPayableInr)
        : s.codAmount
          ? toPaise(s.codAmount)
          : 0;
    const settledPaise = s.carrierCodSettledInr ? toPaise(s.carrierCodSettledInr) : null;
    let group = groups.get(s.userId);
    if (!group) {
      group = {
        vendorId: s.userId,
        vendorName: s.user.name,
        businessName: s.user.vendorProfile?.businessName ?? null,
        walletBalancePaise: s.user.wallet ? toPaise(s.user.wallet.balanceInr) : 0,
        maskedBankAccount: maskAccountNumber(s.user.vendorProfile?.bankAccountEnc),
        ifscCode: s.user.vendorProfile?.ifsc ?? null,
        totalCodPaise: 0,
        carrierSettledCount: 0,
        carrierSettledPaise: 0,
        shipments: [],
      };
      groups.set(s.userId, group);
    }

    group.totalCodPaise += codPaise;
    if (s.carrierCodSettledAt !== null && settledPaise !== null) {
      group.carrierSettledCount += 1;
      group.carrierSettledPaise += settledPaise;
    }
    group.shipments.push({
      id: s.id,
      orderNumber: s.orderNumber,
      awbNumber: s.awbNumber,
      carrierCode: s.carrier.code,
      codAmountInr: fromPaise(codPaise),
      carrierCodSettledInr: settledPaise !== null ? fromPaise(settledPaise) : null,
      carrierCodRef: s.carrierCodRef,
    });
  }

  return Array.from(groups.values()).map((g) => {
    const settledNegativePaise = Math.max(0, -g.walletBalancePaise);
    const pendingDuesPaise = Math.min(g.totalCodPaise, settledNegativePaise);
    const netPayablePaise = g.totalCodPaise - pendingDuesPaise;

    return {
      vendorId: g.vendorId,
      vendorName: g.vendorName,
      businessName: g.businessName,
      eligibleShipmentCount: g.shipments.length,
      carrierSettledCount: g.carrierSettledCount,
      carrierSettledInr: fromPaise(g.carrierSettledPaise),
      totalCodInr: fromPaise(g.totalCodPaise),
      pendingDuesInr: fromPaise(pendingDuesPaise),
      netPayableInr: fromPaise(netPayablePaise),
      maskedBankAccount: g.maskedBankAccount,
      ifscCode: g.ifscCode,
      shipments: g.shipments,
    };
  });
}

interface LockedShipmentForRemittance {
  id: string;
  order_number: string;
  user_id: string;
  payment_mode: string;
  cod_amount: Prisma.Decimal | null;
  canonical_status: string;
  cod_remittance_id: string | null;
}

/**
 * Idempotently creates a `PENDING` COD remittance batch for a vendor under
 * `SELECT ... FOR UPDATE` row locks on shipments and the vendor's wallet.
 */
export async function createCodRemittanceBatch(
  actor: { userId: string; ipAddress?: string | null },
  input: {
    vendorUserId: string;
    shipmentIds?: string[];
    idempotencyKey: string;
    notes?: string;
  },
): Promise<{ remittance: CodRemittanceDto; idempotentReplay: boolean }> {
  const key = input.idempotencyKey.trim();
  if (!key) {
    throw new RemittanceError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required');
  }

  const requestedIds = input.shipmentIds ? Array.from(new Set(input.shipmentIds)).sort() : undefined;

  const existingReplay = await prisma.codRemittance.findUnique({
    where: { idempotencyKey: key },
    include: {
      vendor: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
      shipments: { select: { id: true } },
      _count: { select: { shipments: true } },
    },
  });

  if (existingReplay) {
    if (existingReplay.vendorId !== input.vendorUserId) {
      throw new RemittanceError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key already used for a different vendor',
      );
    }
    if (requestedIds) {
      const existingIds = existingReplay.shipments.map((s) => s.id).sort();
      if (
        existingIds.length !== requestedIds.length ||
        existingIds.some((id, idx) => id !== requestedIds[idx])
      ) {
        throw new RemittanceError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key already used with different shipment selection',
        );
      }
    }
    return { remittance: serializeRemittance(existingReplay), idempotentReplay: true };
  }

  return prisma.$transaction(async (tx) => {
    const concurrentExisting = await tx.codRemittance.findUnique({
      where: { idempotencyKey: key },
      include: {
        vendor: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
        _count: { select: { shipments: true } },
      },
    });
    if (concurrentExisting) {
      if (concurrentExisting.vendorId !== input.vendorUserId) {
        throw new RemittanceError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key already used for a different vendor',
        );
      }
      return { remittance: serializeRemittance(concurrentExisting), idempotentReplay: true };
    }

    const lockedWallet = await tx.$queryRaw<Array<{ id: string; balance_inr: Prisma.Decimal }>>`
      SELECT id, balance_inr FROM wallets WHERE user_id = ${input.vendorUserId}::uuid FOR UPDATE
    `;
    if (lockedWallet.length === 0) {
      throw new RemittanceError(404, 'VENDOR_WALLET_NOT_FOUND', 'Vendor wallet not found');
    }

    let lockedShipments: LockedShipmentForRemittance[];
    if (requestedIds) {
      lockedShipments = await tx.$queryRaw<LockedShipmentForRemittance[]>`
        SELECT id, order_number, user_id, payment_mode, cod_amount, canonical_status, cod_remittance_id
        FROM shipments
        WHERE id = ANY(${requestedIds}::uuid[])
        ORDER BY id
        FOR UPDATE
      `;
      if (lockedShipments.length !== requestedIds.length) {
        throw new RemittanceError(
          404,
          'SHIPMENT_NOT_FOUND',
          'One or more selected shipments were not found',
        );
      }
      for (const row of lockedShipments) {
        if (row.user_id !== input.vendorUserId) {
          throw new RemittanceError(
            409,
            'SHIPMENT_VENDOR_MISMATCH',
            `Shipment ${row.order_number} does not belong to the selected vendor`,
          );
        }
        if (row.payment_mode !== 'COD') {
          throw new RemittanceError(
            409,
            'NOT_COD_SHIPMENT',
            `Shipment ${row.order_number} is not a COD shipment`,
          );
        }
        if (row.canonical_status !== 'DELIVERED') {
          throw new RemittanceError(
            409,
            'SHIPMENT_NOT_DELIVERED',
            `Shipment ${row.order_number} is in ${row.canonical_status} status (expected DELIVERED)`,
          );
        }
        if (row.cod_remittance_id !== null) {
          throw new RemittanceError(
            409,
            'ALREADY_REMITTED',
            `Shipment ${row.order_number} is already included in a remittance batch`,
          );
        }
      }
    } else {
      lockedShipments = await tx.$queryRaw<LockedShipmentForRemittance[]>`
        SELECT id, order_number, user_id, payment_mode, cod_amount, canonical_status, cod_remittance_id
        FROM shipments
        WHERE user_id = ${input.vendorUserId}::uuid
          AND payment_mode = 'COD'
          AND canonical_status = 'DELIVERED'
          AND cod_remittance_id IS NULL
        ORDER BY id
        FOR UPDATE
      `;
      if (lockedShipments.length === 0) {
        throw new RemittanceError(
          409,
          'NO_ELIGIBLE_COD_SHIPMENTS',
          'No eligible delivered COD shipments available for this vendor',
        );
      }
    }

    const lockedIds = lockedShipments.map((s) => s.id);
    const codSplitRows = await tx.partnerPaymentSplit.findMany({
      where: {
        shipmentId: { in: lockedIds },
        paymentFlow: 'COD_SPLIT',
      },
      select: { shipmentId: true, vendorNetPayableInr: true },
    });
    const codSplitPayableMap = new Map(
      codSplitRows.map((sp) => [sp.shipmentId, toPaise(sp.vendorNetPayableInr)]),
    );

    const totalCodPaise = lockedShipments.reduce((sum, row) => {
      const splitVal = codSplitPayableMap.get(row.id);
      if (splitVal !== undefined) return sum + splitVal;
      return sum + (row.cod_amount ? toPaise(row.cod_amount) : 0);
    }, 0);
    const settledNegativePaise = Math.max(0, -toPaise(lockedWallet[0].balance_inr));
    const pendingDuesPaise = Math.min(totalCodPaise, settledNegativePaise);
    const netPayablePaise = totalCodPaise - pendingDuesPaise;

    const batchCode = generateBatchCode();
    const created = await tx.codRemittance.create({
      data: {
        vendorId: input.vendorUserId,
        batchCode,
        totalCodInr: fromPaise(totalCodPaise),
        deductionsInr: fromPaise(pendingDuesPaise),
        netPayableInr: fromPaise(netPayablePaise),
        deductionsJson: {
          settledWalletDeficitInr: fromPaise(pendingDuesPaise),
        },
        payoutMethod: 'BANK_NEFT',
        status: 'PENDING',
        idempotencyKey: key,
        notes: input.notes ?? null,
      },
    });

    const shipmentIds = lockedShipments.map((s) => s.id);
    await tx.shipment.updateMany({
      where: { id: { in: shipmentIds } },
      data: { codRemittanceId: created.id },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'COD_REMITTANCE',
        entityId: created.id,
        action: 'CREATE',
        newValueJson: {
          batchCode,
          vendorId: input.vendorUserId,
          shipmentCount: shipmentIds.length,
          totalCodInr: fromPaise(totalCodPaise),
          deductionsInr: fromPaise(pendingDuesPaise),
          netPayableInr: fromPaise(netPayablePaise),
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    const hydrated = await tx.codRemittance.findUniqueOrThrow({
      where: { id: created.id },
      include: {
        vendor: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
        _count: { select: { shipments: true } },
      },
    });

    return { remittance: serializeRemittance(hydrated), idempotentReplay: false };
  });
}

interface LockedRemittanceRow {
  id: string;
  vendor_id: string;
  batch_code: string;
  total_cod_inr: Prisma.Decimal;
  deductions_inr: Prisma.Decimal;
  net_payable_inr: Prisma.Decimal;
  payout_method: PayoutMethod;
  status: RemittanceStatus;
  utr_number: string | null;
}

/**
 * Settles a `PENDING` COD remittance batch via `BANK_NEFT` (with atomic
 * wallet deficit clearing when dues were withheld) or `WALLET_CREDIT`
 * (crediting full `totalCodInr` directly to the vendor wallet).
 */
export async function settleCodRemittanceBatch(
  actor: { userId: string; ipAddress?: string | null },
  batchId: string,
  input: { payoutMethod: PayoutMethod; utrNumber?: string; notes?: string },
): Promise<{ remittance: CodRemittanceDto; idempotentReplay: boolean }> {
  const utr = input.utrNumber?.trim() || null;
  if (input.payoutMethod === 'BANK_NEFT' && !utr) {
    throw new RemittanceError(400, 'UTR_REQUIRED', 'UTR number is required for BANK_NEFT settlement');
  }

  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<LockedRemittanceRow[]>`
      SELECT id, vendor_id, batch_code, total_cod_inr, deductions_inr, net_payable_inr,
             payout_method, status, utr_number
      FROM cod_remittances
      WHERE id = ${batchId}::uuid
      FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new RemittanceError(404, 'REMITTANCE_NOT_FOUND', 'COD remittance batch not found');
    }
    const batch = locked[0];

    // Lock vendor wallet before checking/mutating balances
    await tx.$queryRaw`SELECT id FROM wallets WHERE user_id = ${batch.vendor_id}::uuid FOR UPDATE`;

    if (batch.status === 'PAID') {
      const sameParams =
        batch.payout_method === input.payoutMethod &&
        (input.payoutMethod === 'WALLET_CREDIT' || batch.utr_number === utr);

      if (!sameParams) {
        throw new RemittanceError(
          409,
          'REMITTANCE_ALREADY_PAID',
          `Batch ${batch.batch_code} was already settled with different parameters`,
        );
      }

      const existing = await tx.codRemittance.findUniqueOrThrow({
        where: { id: batch.id },
        include: {
          vendor: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
          _count: { select: { shipments: true } },
        },
      });
      return { remittance: serializeRemittance(existing), idempotentReplay: true };
    }

    if (batch.status === 'FAILED') {
      throw new RemittanceError(409, 'REMITTANCE_FAILED', 'Cannot settle a failed remittance batch');
    }

    const totalCodPaise = toPaise(batch.total_cod_inr);
    const duesPaise = toPaise(batch.deductions_inr);
    const now = new Date();

    let updatedData: Prisma.CodRemittanceUncheckedUpdateInput;
    if (input.payoutMethod === 'BANK_NEFT') {
      if (duesPaise > 0) {
        await creditWallet({
          userId: batch.vendor_id,
          amountInr: duesPaise / 100,
          category: 'COD_REMITTANCE',
          idempotencyKey: `remit-dues:${batch.id}`,
          referenceId: batch.batch_code,
          tx,
        });
      }
      updatedData = {
        status: 'PAID',
        payoutMethod: 'BANK_NEFT',
        utrNumber: utr,
        settledBy: actor.userId,
        paidAt: now,
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      };
    } else {
      await creditWallet({
        userId: batch.vendor_id,
        amountInr: totalCodPaise / 100,
        category: 'COD_REMITTANCE',
        idempotencyKey: `remit-payout:${batch.id}`,
        referenceId: batch.batch_code,
        tx,
      });
      updatedData = {
        status: 'PAID',
        payoutMethod: 'WALLET_CREDIT',
        deductionsInr: '0.00',
        netPayableInr: fromPaise(totalCodPaise),
        deductionsJson: {
          settledWalletDeficitInr: '0.00',
          mode: 'CREDITED_FULL_TO_WALLET',
        },
        utrNumber: null,
        settledBy: actor.userId,
        paidAt: now,
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      };
    }

    const updated = await tx.codRemittance.update({
      where: { id: batch.id },
      data: updatedData,
      include: {
        vendor: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
        _count: { select: { shipments: true } },
      },
    });

    const remittedShipments = await tx.shipment.findMany({
      where: { codRemittanceId: batch.id },
      select: { id: true, carrierCodSettledAt: true },
    });
    if (remittedShipments.length > 0) {
      const remIds = remittedShipments.map((s) => s.id);
      await tx.partnerPaymentSplit.updateMany({
        where: {
          shipmentId: { in: remIds },
          paymentFlow: 'COD_SPLIT',
          splitStatus: { in: ['PENDING_DELIVERY', 'READY_FOR_REMITTANCE'] },
        },
        data: {
          splitStatus: 'REMITTED',
          vendorSettledAt: now,
        },
      });

      const carrierSettledIds = remittedShipments
        .filter((s) => s.carrierCodSettledAt !== null)
        .map((s) => s.id);
      if (carrierSettledIds.length > 0) {
        await tx.partnerPaymentSplit.updateMany({
          where: {
            shipmentId: { in: carrierSettledIds },
            paymentFlow: 'COD_SPLIT',
            carrierPayableStatus: 'ACCRUED',
          },
          data: {
            carrierPayableStatus: 'NETTED_BY_CARRIER',
            carrierSettledAt: now,
            carrierSettlementRef: utr ?? batch.batch_code,
          },
        });
      }
    }

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'COD_REMITTANCE',
        entityId: batch.id,
        action: 'SETTLE',
        oldValueJson: {
          status: batch.status,
          deductionsInr: fromPaise(duesPaise),
          netPayableInr: fromPaise(toPaise(batch.net_payable_inr)),
        },
        newValueJson: {
          status: 'PAID',
          payoutMethod: input.payoutMethod,
          utrNumber: updated.utrNumber,
          netPayableInr: fromPaise(toPaise(updated.netPayableInr)),
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    const payoutSummary =
      input.payoutMethod === 'BANK_NEFT'
        ? `₹${fromPaise(toPaise(updated.netPayableInr))} transferred via NEFT (UTR: ${utr})${duesPaise > 0 ? ` after ₹${fromPaise(duesPaise)} settled wallet dues` : ''}.`
        : `₹${fromPaise(totalCodPaise)} credited directly to your prepaid wallet.`;

    await tx.notification.create({
      data: {
        userId: batch.vendor_id,
        type: 'COD_REMITTED',
        title: `COD Remittance Settled — ${batch.batch_code}`,
        message: payoutSummary,
        referenceId: batch.batch_code,
      },
    });

    return { remittance: serializeRemittance(updated), idempotentReplay: false };
  });
}

export async function exportRemittanceNeftCsv(batchId: string): Promise<{
  filename: string;
  csv: string;
}> {
  const batch = await prisma.codRemittance.findUnique({
    where: { id: batchId },
    include: {
      vendor: {
        select: {
          name: true,
          vendorProfile: {
            select: { businessName: true, bankAccountEnc: true, ifsc: true },
          },
        },
      },
    },
  });

  if (!batch) {
    throw new RemittanceError(404, 'REMITTANCE_NOT_FOUND', 'COD remittance batch not found');
  }

  const profile = batch.vendor.vendorProfile;
  if (!profile || !profile.bankAccountEnc || !profile.ifsc) {
    throw new RemittanceError(
      400,
      'BANK_DETAILS_MISSING',
      'Vendor bank account details are missing for NEFT export',
    );
  }

  const accountNumber = decrypt(profile.bankAccountEnc, env.encryptionKey);
  const beneficiaryName = profile.businessName || batch.vendor.name;
  const amountInr = fromPaise(toPaise(batch.netPayableInr));

  const csv = serializeCsv(
    ['BatchCode', 'BeneficiaryName', 'AccountNumber', 'IFSC', 'AmountINR', 'Remarks', 'PaymentMode'],
    [
      [
        batch.batchCode,
        beneficiaryName,
        accountNumber,
        profile.ifsc,
        amountInr,
        `COD Remittance ${batch.batchCode}`,
        'NEFT',
      ],
    ],
  );

  return {
    filename: `neft-${batch.batchCode}.csv`,
    csv,
  };
}

export async function listRemittancesForActor(
  actor: { userId: string; role: UserRole },
  query: { status?: RemittanceStatus; page: number; limit: number },
): Promise<CodRemittanceListResponseDto> {
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const where: Prisma.CodRemittanceWhereInput = {
    ...(isAdmin ? {} : { vendorId: actor.userId }),
    ...(query.status ? { status: query.status } : {}),
  };

  const skip = (query.page - 1) * query.limit;
  const [total, rows] = await Promise.all([
    prisma.codRemittance.count({ where }),
    prisma.codRemittance.findMany({
      where,
      include: {
        vendor: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
        _count: { select: { shipments: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: query.limit,
    }),
  ]);

  let eligibleSummary: CodRemittanceListResponseDto['eligibleSummary'];
  if (!isAdmin) {
    const eligible = await prisma.shipment.findMany({
      where: {
        userId: actor.userId,
        paymentMode: 'COD',
        canonicalStatus: 'DELIVERED',
        codRemittanceId: null,
      },
      select: { codAmount: true },
    });
    const totalPaise = eligible.reduce(
      (sum, s) => sum + (s.codAmount ? toPaise(s.codAmount) : 0),
      0,
    );
    eligibleSummary = {
      shipmentCount: eligible.length,
      totalCodInr: fromPaise(totalPaise),
    };
  }

  return {
    remittances: rows.map(serializeRemittance),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
    ...(eligibleSummary ? { eligibleSummary } : {}),
  };
}
