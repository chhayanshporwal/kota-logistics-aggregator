import type { CanonicalStatus, KycStatus, UserRole } from '@prisma/client';
import {
  ANALYTICS_WINDOWS,
  type AdminAnalyticsOverviewDto,
  type AnalyticsWindow,
  type CarrierPerformanceRowDto,
} from '@mca/shared';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { serializeCsv } from '../utils/csv';
import { exportAdminInvoicesCsv } from './invoice.service';
import { fromPaise, toPaise } from './wallet.service';

export class AnalyticsError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AnalyticsError';
  }
}

export const analyticsOverviewQuerySchema = z.object({
  window: z.enum(ANALYTICS_WINDOWS).default('30d'),
});

export const analyticsExportQuerySchema = z.object({
  type: z.enum(['shipments', 'reconciliation', 'gst']),
  window: z.enum(ANALYTICS_WINDOWS).default('30d'),
});

export const vendorKycUpdateSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  notes: z.string().trim().max(500).optional(),
});

const IST_OFFSET_MS = 330 * 60 * 1000;
const STUCK_THRESHOLD_MS = 48 * 60 * 60 * 1000;

export const ACTIVE_IN_TRANSIT_STATUSES = new Set<CanonicalStatus>([
  'PICKUP_SCHEDULED',
  'RECEIVED_AT_HUB',
  'HANDED_OVER_TO_CARRIER',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
]);

export const RTO_STATUSES = new Set<CanonicalStatus>([
  'RTO_INITIATED',
  'RTO_IN_TRANSIT',
  'RTO_RECEIVED_AT_HUB',
  'RTO_DELIVERED_TO_VENDOR',
]);

const NON_TERMINAL_STATUSES: CanonicalStatus[] = [
  'BOOKED',
  'LABEL_GENERATED',
  'PICKUP_SCHEDULED',
  'RECEIVED_AT_HUB',
  'HANDED_OVER_TO_CARRIER',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'NDR_OPEN',
  'RTO_INITIATED',
  'RTO_IN_TRANSIT',
  'RTO_RECEIVED_AT_HUB',
];

export function getWindowStartDate(window: AnalyticsWindow, now: Date = new Date()): Date {
  if (window === 'today') {
    const istNow = new Date(now.getTime() + IST_OFFSET_MS);
    const istMidnightUtc = Date.UTC(
      istNow.getUTCFullYear(),
      istNow.getUTCMonth(),
      istNow.getUTCDate(),
    );
    return new Date(istMidnightUtc - IST_OFFSET_MS);
  }
  const days = window === '7d' ? 7 : 30;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/** Computes percentage rounded to 2 decimals with a strict zero-denominator guard. */
export function computePct(numerator: number, denominator: number): number {
  if (denominator <= 0 || !Number.isFinite(numerator) || !Number.isFinite(denominator)) {
    return 0;
  }
  return Math.round((numerator / denominator) * 10000) / 100;
}

/** Computes net platform margin strictly in integer paise (`customerPrice - gst - carrierCost`). */
export function computeShipmentNetMarginPaise(input: {
  customerPricePaise: number;
  gstPaise: number;
  carrierCostPaise: number;
}): number {
  return input.customerPricePaise - input.gstPaise - input.carrierCostPaise;
}

/** Extracts midpoint SLA hours from carrier pass-through EDD strings like "3-4 business days". */
export function parsePassThroughSlaHours(passThroughEdd: string | null | undefined): number | null {
  if (!passThroughEdd) return null;
  const rangeMatch = passThroughEdd.match(/(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)/);
  if (rangeMatch) {
    const minDays = Number(rangeMatch[1]);
    const maxDays = Number(rangeMatch[2]);
    if (Number.isFinite(minDays) && Number.isFinite(maxDays)) {
      return Math.round(((minDays + maxDays) / 2) * 24 * 10) / 10;
    }
  }
  const singleMatch = passThroughEdd.match(/(\d+(?:\.\d+)?)/);
  if (singleMatch) {
    const days = Number(singleMatch[1]);
    if (Number.isFinite(days)) {
      return Math.round(days * 24 * 10) / 10;
    }
  }
  return null;
}

export async function getAdminAnalyticsOverview(
  window: AnalyticsWindow,
  now: Date = new Date(),
): Promise<AdminAnalyticsOverviewDto> {
  const windowStart = getWindowStartDate(window, now);
  const stuckCutoff = new Date(now.getTime() - STUCK_THRESHOLD_MS);

  const [
    carriers,
    windowShipments,
    openNdrCount,
    stuckRaw,
    disputeRows,
    pendingKycRows,
    unremittedCodRows,
  ] = await Promise.all([
    prisma.carrier.findMany({
      select: { id: true, code: true, name: true, segment: true, isActive: true },
      orderBy: { name: 'asc' },
    }),
    prisma.shipment.findMany({
      where: { createdAt: { gte: windowStart } },
      select: {
        id: true,
        carrierId: true,
        canonicalStatus: true,
        customerPriceInr: true,
        gstInr: true,
        carrierCostInr: true,
        passThroughEdd: true,
        createdAt: true,
        updatedAt: true,
        trackingEvents: {
          where: { canonicalStatus: 'DELIVERED' },
          orderBy: [{ eventTimestamp: 'asc' }],
          take: 1,
          select: { eventTimestamp: true },
        },
      },
    }),
    prisma.ndrCase.count({
      where: {
        actionTaken: 'PENDING',
        createdAt: { gte: windowStart },
      },
    }),
    prisma.shipment.findMany({
      where: {
        canonicalStatus: { in: NON_TERMINAL_STATUSES },
        OR: [
          { lastTrackedAt: { lt: stuckCutoff } },
          { lastTrackedAt: null, updatedAt: { lt: stuckCutoff } },
        ],
      },
      include: { carrier: { select: { code: true } } },
      orderBy: [{ lastTrackedAt: 'asc' }, { updatedAt: 'asc' }],
      take: 50,
    }),
    prisma.weightDiscrepancy.findMany({
      where: { status: { in: ['OPEN', 'DISPUTED'] } },
      include: { shipment: { select: { orderNumber: true } } },
      orderBy: [{ createdAt: 'asc' }],
      take: 50,
    }),
    prisma.user.findMany({
      where: { role: 'VENDOR', kycStatus: 'KYC_SUBMITTED' },
      include: { vendorProfile: { select: { businessName: true, gstin: true } } },
      orderBy: [{ createdAt: 'asc' }],
      take: 50,
    }),
    prisma.shipment.findMany({
      where: {
        paymentMode: 'COD',
        canonicalStatus: 'DELIVERED',
        codRemittanceId: null,
      },
      include: {
        carrier: {
          select: {
            code: true,
            config: { select: { vendorPayoutDays: true } },
          },
        },
        user: { select: { name: true } },
        trackingEvents: {
          where: { canonicalStatus: 'DELIVERED' },
          orderBy: [{ eventTimestamp: 'asc' }],
          take: 1,
          select: { eventTimestamp: true },
        },
      },
      orderBy: [{ updatedAt: 'asc' }],
      take: 100,
    }),
  ]);

  let totalShipments = 0;
  let activeInTransitCount = 0;
  let deliveredCount = 0;
  let rtoCount = 0;
  let grossRevenuePaise = 0;
  let netMarginPaise = 0;

  const carrierAccum = new Map<
    string,
    {
      orderVolume: number;
      deliveredCount: number;
      rtoCount: number;
      lostOrDamagedCount: number;
      deliveryHoursSum: number;
      deliveryHoursCount: number;
      slaHoursSum: number;
      slaHoursCount: number;
      grossRevenuePaise: number;
      netMarginPaise: number;
    }
  >();

  for (const c of carriers) {
    carrierAccum.set(c.id, {
      orderVolume: 0,
      deliveredCount: 0,
      rtoCount: 0,
      lostOrDamagedCount: 0,
      deliveryHoursSum: 0,
      deliveryHoursCount: 0,
      slaHoursSum: 0,
      slaHoursCount: 0,
      grossRevenuePaise: 0,
      netMarginPaise: 0,
    });
  }

  for (const s of windowShipments) {
    totalShipments += 1;
    const isCancelled = s.canonicalStatus === 'CANCELLED';
    const isDelivered = s.canonicalStatus === 'DELIVERED';
    const isRto = RTO_STATUSES.has(s.canonicalStatus);
    const isLostOrDamaged = s.canonicalStatus === 'LOST_OR_DAMAGED';

    if (ACTIVE_IN_TRANSIT_STATUSES.has(s.canonicalStatus)) {
      activeInTransitCount += 1;
    }
    if (isDelivered) {
      deliveredCount += 1;
    }
    if (isRto) {
      rtoCount += 1;
    }

    const custPaise = toPaise(s.customerPriceInr);
    const gstPaise = toPaise(s.gstInr);
    const costPaise = toPaise(s.carrierCostInr);
    const marginPaise = isCancelled
      ? 0
      : computeShipmentNetMarginPaise({
          customerPricePaise: custPaise,
          gstPaise,
          carrierCostPaise: costPaise,
        });
    const revPaise = isCancelled ? 0 : custPaise;

    grossRevenuePaise += revPaise;
    netMarginPaise += marginPaise;

    const bucket = carrierAccum.get(s.carrierId);
    if (bucket) {
      bucket.orderVolume += 1;
      if (isDelivered) {
        bucket.deliveredCount += 1;
        const deliveredAt = s.trackingEvents[0]?.eventTimestamp ?? s.updatedAt;
        const hours = Math.max(0, (deliveredAt.getTime() - s.createdAt.getTime()) / (60 * 60 * 1000));
        bucket.deliveryHoursSum += hours;
        bucket.deliveryHoursCount += 1;
      }
      if (isRto) {
        bucket.rtoCount += 1;
      }
      if (isLostOrDamaged) {
        bucket.lostOrDamagedCount += 1;
      }
      const slaHours = parsePassThroughSlaHours(s.passThroughEdd);
      if (slaHours !== null) {
        bucket.slaHoursSum += slaHours;
        bucket.slaHoursCount += 1;
      }
      bucket.grossRevenuePaise += revPaise;
      bucket.netMarginPaise += marginPaise;
    }
  }

  const carrierMatrix: CarrierPerformanceRowDto[] = carriers
    .map((c) => {
      const b = carrierAccum.get(c.id)!;
      return {
        carrierId: c.id,
        carrierCode: c.code,
        carrierName: c.name,
        segment: c.segment,
        isActive: c.isActive,
        orderVolume: b.orderVolume,
        deliveredCount: b.deliveredCount,
        deliverySuccessPct: computePct(b.deliveredCount, b.orderVolume),
        rtoCount: b.rtoCount,
        rtoPct: computePct(b.rtoCount, b.orderVolume),
        lostOrDamagedCount: b.lostOrDamagedCount,
        avgDeliveryHours:
          b.deliveryHoursCount > 0
            ? Math.round((b.deliveryHoursSum / b.deliveryHoursCount) * 10) / 10
            : null,
        avgSlaHours:
          b.slaHoursCount > 0
            ? Math.round((b.slaHoursSum / b.slaHoursCount) * 10) / 10
            : null,
        grossRevenueInr: fromPaise(b.grossRevenuePaise),
        netMarginInr: fromPaise(b.netMarginPaise),
      };
    })
    .sort((a, b) => b.orderVolume - a.orderVolume || a.carrierName.localeCompare(b.carrierName));

  const stuckShipments = stuckRaw.map((s) => {
    const lastTs = s.lastTrackedAt ?? s.updatedAt;
    const hoursStuck = Math.max(48, Math.floor((now.getTime() - lastTs.getTime()) / (60 * 60 * 1000)));
    return {
      id: s.id,
      orderNumber: s.orderNumber,
      awbNumber: s.awbNumber,
      carrierCode: s.carrier.code,
      canonicalStatus: s.canonicalStatus,
      hoursStuck,
    };
  });

  const openWeightDisputes = disputeRows.map((d) => ({
    id: d.id,
    shipmentId: d.shipmentId,
    orderNumber: d.shipment.orderNumber,
    differentialInr: fromPaise(toPaise(d.differentialInr)),
    status: d.status,
    createdAt: d.createdAt.toISOString(),
  }));

  const pendingVendorKycs = pendingKycRows.map((u) => ({
    userId: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    businessName: u.vendorProfile?.businessName ?? null,
    gstin: u.vendorProfile?.gstin ?? null,
    createdAt: u.createdAt.toISOString(),
  }));

  const overdueCodRemittances = unremittedCodRows
    .map((s) => {
      const vendorPayoutDays = s.carrier.config?.vendorPayoutDays ?? 7;
      const deliveredAt = s.trackingEvents[0]?.eventTimestamp ?? s.updatedAt;
      const deadlineMs = deliveredAt.getTime() + vendorPayoutDays * 24 * 60 * 60 * 1000;
      const overdueMs = now.getTime() - deadlineMs;
      if (overdueMs <= 0) return null;
      const daysOverdue = Math.round((overdueMs / (24 * 60 * 60 * 1000)) * 10) / 10;
      return {
        vendorId: s.userId,
        vendorName: s.user.name,
        shipmentId: s.id,
        orderNumber: s.orderNumber,
        awbNumber: s.awbNumber,
        carrierCode: s.carrier.code,
        codAmountInr: fromPaise(s.codAmount ? toPaise(s.codAmount) : 0),
        deliveredAt: deliveredAt.toISOString(),
        vendorPayoutDays,
        daysOverdue,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  return {
    kpis: {
      window,
      totalShipments,
      activeInTransitCount,
      deliveredCount,
      deliveredPct: computePct(deliveredCount, totalShipments),
      rtoCount,
      rtoPct: computePct(rtoCount, totalShipments),
      openNdrCount,
      grossRevenueInr: fromPaise(grossRevenuePaise),
      netMarginInr: fromPaise(netMarginPaise),
    },
    carrierMatrix,
    exceptions: {
      stuckShipments,
      openWeightDisputes,
      pendingVendorKycs,
      overdueCodRemittances,
    },
  };
}

export async function exportAdminCsv(
  type: 'shipments' | 'reconciliation' | 'gst',
  window: AnalyticsWindow,
): Promise<{ filename: string; csv: string }> {
  const windowStart = getWindowStartDate(window);

  if (type === 'gst') {
    const csv = await exportAdminInvoicesCsv({ from: windowStart.toISOString() });
    return { filename: `gst-report-${window}.csv`, csv };
  }

  if (type === 'shipments') {
    const rows = await prisma.shipment.findMany({
      where: { createdAt: { gte: windowStart } },
      include: { carrier: { select: { code: true } } },
      orderBy: [{ createdAt: 'desc' }],
    });

    const headers = [
      'orderNumber',
      'awbNumber',
      'carrierCode',
      'serviceType',
      'fulfillmentMode',
      'canonicalStatus',
      'chargeableWeightKg',
      'customerPriceInr',
      'carrierCostInr',
      'gstInr',
      'netMarginInr',
      'createdAt',
    ] as const;

    const csvRows = rows.map((s) => {
      const isCancelled = s.canonicalStatus === 'CANCELLED';
      const marginPaise = isCancelled
        ? 0
        : computeShipmentNetMarginPaise({
            customerPricePaise: toPaise(s.customerPriceInr),
            gstPaise: toPaise(s.gstInr),
            carrierCostPaise: toPaise(s.carrierCostInr),
          });
      return [
        s.orderNumber,
        s.awbNumber ?? '',
        s.carrier.code,
        s.serviceType,
        s.fulfillmentMode,
        s.canonicalStatus,
        Number(s.chargeableWeightKg).toFixed(3),
        fromPaise(toPaise(s.customerPriceInr)),
        fromPaise(toPaise(s.carrierCostInr)),
        fromPaise(toPaise(s.gstInr)),
        fromPaise(marginPaise),
        s.createdAt.toISOString(),
      ];
    });

    return {
      filename: `shipments-ledger-${window}.csv`,
      csv: serializeCsv(headers, csvRows),
    };
  }

  // type === 'reconciliation'
  const rows = await prisma.shipment.findMany({
    where: {
      createdAt: { gte: windowStart },
      paymentMode: 'COD',
    },
    include: {
      user: { select: { name: true } },
      codRemittance: { select: { batchCode: true, status: true } },
    },
    orderBy: [{ createdAt: 'desc' }],
  });

  const headers = [
    'orderNumber',
    'awbNumber',
    'vendorName',
    'paymentMode',
    'codAmountInr',
    'carrierSettledInr',
    'varianceInr',
    'remittanceBatchCode',
    'payoutStatus',
  ] as const;

  const csvRows = rows.map((s) => {
    const codPaise = s.codAmount ? toPaise(s.codAmount) : 0;
    const settledPaise = s.carrierCodSettledInr ? toPaise(s.carrierCodSettledInr) : null;
    const variancePaise = settledPaise !== null ? settledPaise - codPaise : null;
    return [
      s.orderNumber,
      s.awbNumber ?? '',
      s.user.name,
      s.paymentMode,
      fromPaise(codPaise),
      settledPaise !== null ? fromPaise(settledPaise) : '',
      variancePaise !== null ? fromPaise(variancePaise) : '',
      s.codRemittance?.batchCode ?? '',
      s.codRemittance?.status ?? 'UNREMITTED',
    ];
  });

  return {
    filename: `cod-reconciliation-${window}.csv`,
    csv: serializeCsv(headers, csvRows),
  };
}

export async function updateVendorKycStatus(
  actor: { userId: string; ipAddress?: string | null },
  vendorUserId: string,
  input: z.infer<typeof vendorKycUpdateSchema>,
): Promise<{ userId: string; kycStatus: KycStatus }> {
  const nextStatus: KycStatus = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';

  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<
      Array<{ id: string; role: UserRole; kyc_status: KycStatus }>
    >`
      SELECT id, role, kyc_status
      FROM users
      WHERE id = ${vendorUserId}::uuid
      FOR UPDATE
    `;

    if (locked.length === 0) {
      throw new AnalyticsError(404, 'USER_NOT_FOUND', 'Vendor user not found');
    }
    const target = locked[0];
    if (target.role !== 'VENDOR') {
      throw new AnalyticsError(400, 'NOT_A_VENDOR', 'KYC updates apply only to VENDOR accounts');
    }

    await tx.user.update({
      where: { id: target.id },
      data: { kycStatus: nextStatus },
    });

    if (nextStatus === 'APPROVED') {
      await tx.vendorProfile.updateMany({
        where: { userId: target.id },
        data: { verifiedBy: actor.userId },
      });
    }

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'VENDOR_KYC',
        entityId: target.id,
        action: 'ADMIN_KYC_UPDATE',
        oldValueJson: { kycStatus: target.kyc_status },
        newValueJson: {
          kycStatus: nextStatus,
          ...(input.notes ? { notes: input.notes } : {}),
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    return { userId: target.id, kycStatus: nextStatus };
  });
}
