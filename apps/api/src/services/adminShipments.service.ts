import type { BookingChannel, CanonicalStatus, DiscrepancyStatus, Prisma, UserRole } from '@prisma/client';
import {
  ADMIN_SHIPMENT_WINDOWS,
  BOOKING_CHANNELS,
  CANONICAL_STATUSES,
  PAYMENT_MODES,
  type AddressInfo,
  type AdminCodSettlementStatus,
  type AdminShipmentDetailDto,
  type AdminShipmentListItemDto,
  type AdminShipmentListResponseDto,
  type AdminShipmentSummaryDto,
  type DimensionsCm,
} from '@mca/shared';
import { z } from 'zod';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import { prisma } from '../db/prisma';
import { serializeCsv } from '../utils/csv';
import {
  ACTIVE_IN_TRANSIT_STATUSES,
  computeShipmentNetMarginPaise,
  getWindowStartDate,
  RTO_STATUSES,
} from './analytics.service';
import { HubError } from './hub.service';
import { cancelHubCounterBooking } from './hubCounter.service';
import { reversePartnerSplitOnCancel } from './partnerSplit.service';
import { emitPartnerWebhookBestEffort } from './partnerWebhook.service';
import { resolveCarrierAdapter, type CarrierWithConfigAndCards } from './rateComparison.service';
import { invalidateTrackingCache } from './tracking.service';
import { creditWallet, fromPaise, releaseWalletHold, toPaise } from './wallet.service';

export class AdminShipmentError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AdminShipmentError';
  }
}

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

const isoDateParamSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .refine((v) => !Number.isNaN(new Date(v).getTime()), 'Invalid ISO date filter')
    .optional(),
);

export const adminShipmentsFilterSchema = z.object({
  carrierId: z.preprocess(emptyToUndefined, z.string().uuid('Invalid carrierId').optional()),
  status: z.preprocess(emptyToUndefined, z.enum(CANONICAL_STATUSES).optional()),
  paymentMode: z.preprocess(emptyToUndefined, z.enum(PAYMENT_MODES).optional()),
  bookingChannel: z.preprocess(emptyToUndefined, z.enum(BOOKING_CHANNELS).optional()),
  window: z.preprocess(emptyToUndefined, z.enum(ADMIN_SHIPMENT_WINDOWS).default('all')),
  from: isoDateParamSchema,
  to: isoDateParamSchema,
  search: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
});

export const adminShipmentsListQuerySchema = adminShipmentsFilterSchema.extend({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type AdminShipmentsFilterInput = z.infer<typeof adminShipmentsFilterSchema>;
export type AdminShipmentsListQueryInput = z.infer<typeof adminShipmentsListQuerySchema>;

function parseDateBoundary(value: string, isEndBoundary: boolean): Date {
  const dateOnlyMatch = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (dateOnlyMatch && isEndBoundary) {
    return new Date(`${value}T23:59:59.999Z`);
  }
  return new Date(value);
}

export function buildAdminShipmentWhere(
  filters: AdminShipmentsFilterInput,
  now: Date = new Date(),
): Prisma.ShipmentWhereInput {
  const where: Prisma.ShipmentWhereInput = {};

  if (filters.carrierId) {
    where.carrierId = filters.carrierId;
  }
  if (filters.status) {
    where.canonicalStatus = filters.status;
  }
  if (filters.paymentMode) {
    where.paymentMode = filters.paymentMode;
  }
  if (filters.bookingChannel) {
    where.bookingChannel = filters.bookingChannel;
  }

  const gteDate = filters.from
    ? parseDateBoundary(filters.from, false)
    : filters.window !== 'all'
      ? getWindowStartDate(filters.window, now)
      : undefined;
  const lteDate = filters.to ? parseDateBoundary(filters.to, true) : undefined;

  if (gteDate || lteDate) {
    where.createdAt = {
      ...(gteDate ? { gte: gteDate } : {}),
      ...(lteDate ? { lte: lteDate } : {}),
    };
  }

  const term = filters.search?.trim();
  if (term) {
    const destPinFilter: Prisma.ShipmentWhereInput = {
      destJson: { path: ['pincode'], string_contains: term },
    };
    where.OR = [
      { orderNumber: { contains: term, mode: 'insensitive' } },
      { awbNumber: { contains: term, mode: 'insensitive' } },
      { user: { name: { contains: term, mode: 'insensitive' } } },
      { user: { email: { contains: term, mode: 'insensitive' } } },
      destPinFilter,
    ];
  }

  return where;
}

function resolveCodSettlementStatus(s: {
  paymentMode: 'PREPAID' | 'COD';
  codRemittance: { status: AdminCodSettlementStatus } | null;
  carrierCodSettledInr: Prisma.Decimal | null;
}): AdminCodSettlementStatus {
  if (s.paymentMode !== 'COD') return 'NOT_COD';
  if (s.codRemittance) return s.codRemittance.status;
  if (s.carrierCodSettledInr !== null) return 'SETTLED_BY_CARRIER';
  return 'UNREMITTED';
}

const listInclude = {
  carrier: { select: { id: true, code: true, name: true } },
  user: { select: { id: true, name: true, email: true, role: true } },
  bookedByStaff: { select: { name: true } },
  gstInvoice: { select: { invoiceNumber: true } },
  manifests: {
    orderBy: [{ manifest: { createdAt: 'desc' as const } }],
    take: 1,
    include: { manifest: { select: { manifestCode: true } } },
  },
  codRemittance: { select: { batchCode: true, status: true } },
  weightDiscrepancy: { select: { status: true } },
  claim: { select: { status: true } },
} satisfies Prisma.ShipmentInclude;

type AdminShipmentListRow = Prisma.ShipmentGetPayload<{ include: typeof listInclude }>;

function serializeListItem(s: AdminShipmentListRow): AdminShipmentListItemDto {
  const origin = s.originJson as unknown as AddressInfo;
  const dest = s.destJson as unknown as AddressInfo;
  const isCancelled = s.canonicalStatus === 'CANCELLED';

  const customerPaise = toPaise(s.customerPriceInr);
  const carrierCostPaise = toPaise(s.carrierCostInr);
  const gstPaise = toPaise(s.gstInr);
  const netMarginPaise = isCancelled
    ? 0
    : computeShipmentNetMarginPaise({
        customerPricePaise: customerPaise,
        gstPaise,
        carrierCostPaise,
      });

  return {
    id: s.id,
    orderNumber: s.orderNumber,
    awbNumber: s.awbNumber,
    carrierId: s.carrier.id,
    carrierCode: s.carrier.code,
    carrierName: s.carrier.name,
    serviceType: s.serviceType,
    fulfillmentMode: s.fulfillmentMode,
    direction: s.direction,
    paymentMode: s.paymentMode,
    canonicalStatus: s.canonicalStatus,
    ownerId: s.user.id,
    ownerName: s.user.name,
    ownerEmail: s.user.email,
    ownerRole: s.user.role,
    originCity: origin.city,
    originPincode: origin.pincode,
    destCity: dest.city,
    destState: dest.state,
    destPincode: dest.pincode,
    declaredWeightKg: Number(s.declaredWeightKg).toFixed(3),
    chargeableWeightKg: Number(s.chargeableWeightKg).toFixed(3),
    actualHubWeightKg: s.actualHubWeightKg ? Number(s.actualHubWeightKg).toFixed(3) : null,
    declaredValueInr: fromPaise(toPaise(s.declaredValue)),
    customerPriceInr: fromPaise(customerPaise),
    carrierCostInr: fromPaise(carrierCostPaise),
    gstInr: fromPaise(gstPaise),
    netMarginInr: fromPaise(netMarginPaise),
    codAmountInr: s.codAmount ? fromPaise(toPaise(s.codAmount)) : null,
    carrierCodSettledInr: s.carrierCodSettledInr ? fromPaise(toPaise(s.carrierCodSettledInr)) : null,
    codSettlementStatus: resolveCodSettlementStatus(s),
    invoiceNumber: s.gstInvoice?.invoiceNumber ?? null,
    manifestCode: s.manifests[0]?.manifest.manifestCode ?? null,
    remittanceBatchCode: s.codRemittance?.batchCode ?? null,
    discrepancyStatus: s.weightDiscrepancy?.status ?? null,
    claimStatus: s.claim?.status ?? null,
    bookingChannel: s.bookingChannel,
    bookedByStaffName: s.bookedByStaff?.name ?? null,
    counterPaymentMode: s.counterPaymentMode ?? null,
    counterPaymentRef: s.counterPaymentRef ?? null,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

export async function listAdminShipments(
  query: AdminShipmentsListQueryInput,
): Promise<AdminShipmentListResponseDto> {
  const where = buildAdminShipmentWhere(query);
  const skip = (query.page - 1) * query.limit;

  const [total, rows, summaryRows] = await Promise.all([
    prisma.shipment.count({ where }),
    prisma.shipment.findMany({
      where,
      include: listInclude,
      orderBy: [{ createdAt: 'desc' }],
      skip,
      take: query.limit,
    }),
    prisma.shipment.findMany({
      where,
      select: {
        canonicalStatus: true,
        paymentMode: true,
        codAmount: true,
        customerPriceInr: true,
        carrierCostInr: true,
        gstInr: true,
      },
    }),
  ]);

  let deliveredCount = 0;
  let inTransitCount = 0;
  let rtoCount = 0;
  let cancelledCount = 0;
  let grossRevenuePaise = 0;
  let carrierCostPaise = 0;
  let gstPaise = 0;
  let netMarginPaise = 0;
  let codTotalPaise = 0;

  for (const r of summaryRows) {
    if (r.canonicalStatus === 'DELIVERED') deliveredCount += 1;
    if (ACTIVE_IN_TRANSIT_STATUSES.has(r.canonicalStatus)) inTransitCount += 1;
    if (RTO_STATUSES.has(r.canonicalStatus)) rtoCount += 1;
    if (r.canonicalStatus === 'CANCELLED') {
      cancelledCount += 1;
      continue;
    }

    const custP = toPaise(r.customerPriceInr);
    const costP = toPaise(r.carrierCostInr);
    const gstP = toPaise(r.gstInr);

    grossRevenuePaise += custP;
    carrierCostPaise += costP;
    gstPaise += gstP;
    netMarginPaise += computeShipmentNetMarginPaise({
      customerPricePaise: custP,
      gstPaise: gstP,
      carrierCostPaise: costP,
    });
    if (r.paymentMode === 'COD' && r.codAmount) {
      codTotalPaise += toPaise(r.codAmount);
    }
  }

  const summary: AdminShipmentSummaryDto = {
    totalCount: total,
    deliveredCount,
    inTransitCount,
    rtoCount,
    cancelledCount,
    grossRevenueInr: fromPaise(grossRevenuePaise),
    carrierCostInr: fromPaise(carrierCostPaise),
    gstInr: fromPaise(gstPaise),
    netMarginInr: fromPaise(netMarginPaise),
    codTotalInr: fromPaise(codTotalPaise),
  };

  return {
    shipments: rows.map(serializeListItem),
    summary,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.limit)),
    },
  };
}

export async function getAdminShipmentDetail(shipmentId: string): Promise<AdminShipmentDetailDto> {
  const s = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          role: true,
          kycStatus: true,
          vendorProfile: {
            select: { businessName: true, gstin: true, pan: true },
          },
        },
      },
      carrier: {
        select: {
          id: true,
          code: true,
          name: true,
          segment: true,
          integrationMode: true,
        },
      },
      bookedByStaff: { select: { name: true } },
      gstInvoice: true,
      weightDiscrepancy: true,
      manifests: {
        orderBy: [{ manifest: { createdAt: 'desc' } }],
        take: 1,
        include: {
          manifest: {
            select: {
              id: true,
              manifestCode: true,
              pickupToken: true,
              handedOverAt: true,
              createdAt: true,
            },
          },
        },
      },
      ndrCases: {
        orderBy: [{ createdAt: 'desc' }],
      },
      claim: true,
      codRemittance: {
        select: {
          id: true,
          batchCode: true,
          status: true,
          payoutMethod: true,
          utrNumber: true,
          paidAt: true,
          createdAt: true,
        },
      },
      trackingEvents: {
        orderBy: [{ eventTimestamp: 'asc' }, { createdAt: 'asc' }],
      },
    },
  });

  if (!s) {
    throw new AdminShipmentError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
  }

  const isCancelled = s.canonicalStatus === 'CANCELLED';
  const customerPaise = toPaise(s.customerPriceInr);
  const carrierCostPaise = toPaise(s.carrierCostInr);
  const gstPaise = toPaise(s.gstInr);
  const codFeePaise = s.codFeeInr ? toPaise(s.codFeeInr) : 0;
  const markupPaise = Math.max(0, customerPaise - gstPaise - carrierCostPaise - codFeePaise);
  const netMarginPaise = isCancelled
    ? 0
    : computeShipmentNetMarginPaise({
        customerPricePaise: customerPaise,
        gstPaise,
        carrierCostPaise,
      });

  const latestManifest = s.manifests[0]?.manifest ?? null;

  return {
    id: s.id,
    orderNumber: s.orderNumber,
    awbNumber: s.awbNumber,
    direction: s.direction,
    serviceType: s.serviceType,
    fulfillmentMode: s.fulfillmentMode,
    paymentMode: s.paymentMode,
    canonicalStatus: s.canonicalStatus,
    routingCode: s.routingCode,
    passThroughEdd: s.passThroughEdd,
    ewayBillNo: s.ewayBillNo,
    labelUrl: s.labelUrl ? `/api/v1/shipments/${s.id}/label` : null,
    parentShipmentId: s.parentShipmentId,
    isExternalReturn: s.isExternalReturn,
    externalLabelRef: s.externalLabelRef,
    bookingChannel: s.bookingChannel,
    bookedByStaffName: s.bookedByStaff?.name ?? null,
    counterPaymentMode: s.counterPaymentMode ?? null,
    counterPaymentRef: s.counterPaymentRef ?? null,
    lastTrackedAt: s.lastTrackedAt ? s.lastTrackedAt.toISOString() : null,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    owner: {
      id: s.user.id,
      name: s.user.name,
      email: s.user.email,
      phone: s.user.phone,
      role: s.user.role,
      kycStatus: s.user.kycStatus,
      vendorProfile: s.user.vendorProfile
        ? {
            businessName: s.user.vendorProfile.businessName,
            gstin: s.user.vendorProfile.gstin,
            pan: s.user.vendorProfile.pan,
          }
        : null,
    },
    carrier: s.carrier,
    origin: s.originJson as unknown as AddressInfo,
    destination: s.destJson as unknown as AddressInfo,
    weights: {
      declaredWeightKg: Number(s.declaredWeightKg).toFixed(3),
      dimensionsCm: (s.dimensionsJson as unknown as DimensionsCm | null) ?? null,
      chargeableWeightKg: Number(s.chargeableWeightKg).toFixed(3),
      actualHubWeightKg: s.actualHubWeightKg ? Number(s.actualHubWeightKg).toFixed(3) : null,
    },
    financials: {
      declaredValueInr: fromPaise(toPaise(s.declaredValue)),
      carrierCostInr: fromPaise(carrierCostPaise),
      markupInr: fromPaise(markupPaise),
      codFeeInr: fromPaise(codFeePaise),
      gstInr: fromPaise(gstPaise),
      customerPriceInr: fromPaise(customerPaise),
      netMarginInr: fromPaise(netMarginPaise),
      codAmountInr: s.codAmount ? fromPaise(toPaise(s.codAmount)) : null,
      carrierCodSettledInr: s.carrierCodSettledInr
        ? fromPaise(toPaise(s.carrierCodSettledInr))
        : null,
      carrierCodSettledAt: s.carrierCodSettledAt ? s.carrierCodSettledAt.toISOString() : null,
      carrierCodRef: s.carrierCodRef,
      fuelSurchargeInr: fromPaise(toPaise(s.fuelSurchargeInr)),
      docketFeeInr: fromPaise(toPaise(s.docketFeeInr)),
      odaFeeInr: fromPaise(toPaise(s.odaFeeInr)),
      oversizeFeeInr: fromPaise(toPaise(s.oversizeFeeInr)),
      handlingSecurityFeeInr: fromPaise(toPaise(s.handlingSecurityFeeInr)),
      insuranceFeeInr: fromPaise(toPaise(s.insuranceFeeInr)),
      insuredValueInr: fromPaise(toPaise(s.insuredValueInr)),
    },
    handling: {
      hubBinLocation: s.hubBinLocation ?? null,
      pieceCount: s.pieceCount,
      isFragile: s.isFragile,
      isCritical: s.isCritical,
      isOdaPincode: s.isOdaPincode,
      deliveryVerificationMode: s.deliveryVerificationMode,
      specialHandlingNotes: s.specialHandlingNotes ?? null,
      tamperEvidentSealNo: s.tamperEvidentSealNo ?? null,
      insuranceOpted: s.insuranceOpted,
    },
    gstInvoice: s.gstInvoice
      ? {
          id: s.gstInvoice.id,
          invoiceNumber: s.gstInvoice.invoiceNumber,
          sacCode: s.gstInvoice.sacCode,
          sellerGstin: s.gstInvoice.sellerGstin,
          buyerGstin: s.gstInvoice.buyerGstin,
          placeOfSupplyCode: s.gstInvoice.placeOfSupplyCode,
          isIntraState: s.gstInvoice.isIntraState,
          taxableAmountInr: fromPaise(toPaise(s.gstInvoice.taxableAmountInr)),
          cgstInr: fromPaise(toPaise(s.gstInvoice.cgstInr)),
          sgstInr: fromPaise(toPaise(s.gstInvoice.sgstInr)),
          igstInr: fromPaise(toPaise(s.gstInvoice.igstInr)),
          totalAmountInr: fromPaise(toPaise(s.gstInvoice.totalAmountInr)),
          issuedAt: s.gstInvoice.issuedAt.toISOString(),
        }
      : null,
    weightDiscrepancy: s.weightDiscrepancy
      ? {
          id: s.weightDiscrepancy.id,
          shipmentId: s.weightDiscrepancy.shipmentId,
          orderNumber: s.orderNumber,
          awbNumber: s.awbNumber,
          userId: s.weightDiscrepancy.userId,
          declaredWeightKg: Number(s.weightDiscrepancy.declaredWeightKg).toFixed(3),
          actualWeightKg: Number(s.weightDiscrepancy.actualWeightKg).toFixed(3),
          declaredChargeableKg: Number(s.weightDiscrepancy.declaredChargeableKg).toFixed(3),
          actualChargeableKg: Number(s.weightDiscrepancy.actualChargeableKg).toFixed(3),
          differentialInr: fromPaise(toPaise(s.weightDiscrepancy.differentialInr)),
          status: s.weightDiscrepancy.status,
          disputeDeadlineAt: s.weightDiscrepancy.disputeDeadlineAt.toISOString(),
          disputeReason: s.weightDiscrepancy.disputeReason,
          resolutionNotes: s.weightDiscrepancy.resolutionNotes,
          resolvedBy: s.weightDiscrepancy.resolvedBy,
          resolvedAt: s.weightDiscrepancy.resolvedAt
            ? s.weightDiscrepancy.resolvedAt.toISOString()
            : null,
          createdAt: s.weightDiscrepancy.createdAt.toISOString(),
          updatedAt: s.weightDiscrepancy.updatedAt.toISOString(),
        }
      : null,
    manifest: latestManifest
      ? {
          id: latestManifest.id,
          manifestCode: latestManifest.manifestCode,
          pickupToken: latestManifest.pickupToken,
          handedOverAt: latestManifest.handedOverAt
            ? latestManifest.handedOverAt.toISOString()
            : null,
          createdAt: latestManifest.createdAt.toISOString(),
        }
      : null,
    ndrCases: s.ndrCases.map((n) => ({
      id: n.id,
      reasonCode: n.reasonCode,
      attemptCount: n.attemptCount,
      actionTaken: n.actionTaken,
      updatedPhone: n.updatedPhone,
      updatedInstructions: n.updatedInstructions,
      resolvedAt: n.resolvedAt ? n.resolvedAt.toISOString() : null,
      createdAt: n.createdAt.toISOString(),
    })),
    claim: s.claim
      ? {
          id: s.claim.id,
          claimNumber: s.claim.claimNumber,
          shipmentId: s.claim.shipmentId,
          orderNumber: s.orderNumber,
          awbNumber: s.awbNumber,
          userId: s.claim.userId,
          carrierId: s.claim.carrierId,
          carrierCode: s.carrier.code,
          carrierName: s.carrier.name,
          reason: s.claim.reason,
          description: s.claim.description,
          evidenceUrls: Array.isArray(s.claim.evidenceUrlsJson)
            ? (s.claim.evidenceUrlsJson as string[])
            : [],
          declaredValueInr: fromPaise(toPaise(s.claim.declaredValueInr)),
          claimedAmountInr: fromPaise(toPaise(s.claim.claimedAmountInr)),
          liabilityCapInr: fromPaise(toPaise(s.claim.liabilityCapInr)),
          approvedAmountInr: s.claim.approvedAmountInr
            ? fromPaise(toPaise(s.claim.approvedAmountInr))
            : null,
          status: s.claim.status,
          adminNotes: s.claim.adminNotes,
          reviewedBy: s.claim.reviewedBy,
          reviewedAt: s.claim.reviewedAt ? s.claim.reviewedAt.toISOString() : null,
          paidAt: s.claim.paidAt ? s.claim.paidAt.toISOString() : null,
          createdAt: s.claim.createdAt.toISOString(),
          updatedAt: s.claim.updatedAt.toISOString(),
        }
      : null,
    codRemittance: s.codRemittance
      ? {
          id: s.codRemittance.id,
          batchCode: s.codRemittance.batchCode,
          status: s.codRemittance.status,
          payoutMethod: s.codRemittance.payoutMethod,
          utrNumber: s.codRemittance.utrNumber,
          paidAt: s.codRemittance.paidAt ? s.codRemittance.paidAt.toISOString() : null,
          createdAt: s.codRemittance.createdAt.toISOString(),
        }
      : null,
    trackingEvents: s.trackingEvents.map((ev) => ({
      id: ev.id,
      canonicalStatus: ev.canonicalStatus,
      rawCarrierStatus: ev.rawCarrierStatus,
      location: ev.location,
      remarks: ev.remarks,
      eventTimestamp: ev.eventTimestamp.toISOString(),
      source: ev.source,
    })),
  };
}

const EXPORT_HEADERS = [
  'OrderNumber',
  'AWB',
  'Carrier',
  'CarrierCode',
  'ServiceType',
  'FulfillmentMode',
  'Direction',
  'Status',
  'CustomerOrVendor',
  'OwnerEmail',
  'OriginPincode',
  'DestCity',
  'DestState',
  'DestPincode',
  'DeclaredWeightKg',
  'ChargeableWeightKg',
  'ActualHubWeightKg',
  'PaymentMode',
  'DeclaredValueINR',
  'CodAmountINR',
  'CarrierCostINR',
  'GstINR',
  'CustomerPriceINR',
  'NetMarginINR',
  'InvoiceNumber',
  'ManifestCode',
  'RemittanceBatch',
  'CarrierCodSettledINR',
  'ClaimStatus',
  'DiscrepancyStatus',
  'BookingChannel',
  'BookedByStaff',
  'CounterPaymentMode',
  'CounterPaymentRef',
  'HubBinLocation',
  'Pieces',
  'IsFragile',
  'IsCritical',
  'DeliveryPodMode',
  'TamperSealNo',
  'InsuranceOpted',
  'InsuranceFeeINR',
  'HandlingSecurityFeeINR',
  'OdaFeeINR',
  'OversizeFeeINR',
  'CreatedAt',
] as const;

export async function exportAdminShipmentsCsv(
  filters: AdminShipmentsFilterInput,
): Promise<{ filename: string; csv: string }> {
  const where = buildAdminShipmentWhere(filters);
  const rows = await prisma.shipment.findMany({
    where,
    include: listInclude,
    orderBy: [{ createdAt: 'desc' }],
  });

  const csvRows = rows.map((row) => {
    const item = serializeListItem(row);
    return [
      item.orderNumber,
      item.awbNumber ?? '',
      item.carrierName,
      item.carrierCode,
      item.serviceType,
      item.fulfillmentMode,
      item.direction,
      item.canonicalStatus,
      item.ownerName,
      item.ownerEmail,
      item.originPincode,
      item.destCity,
      item.destState,
      item.destPincode,
      item.declaredWeightKg,
      item.chargeableWeightKg,
      item.actualHubWeightKg ?? '',
      item.paymentMode,
      item.declaredValueInr,
      item.codAmountInr ?? '',
      item.carrierCostInr,
      item.gstInr,
      item.customerPriceInr,
      item.netMarginInr,
      item.invoiceNumber ?? '',
      item.manifestCode ?? '',
      item.remittanceBatchCode ?? '',
      item.carrierCodSettledInr ?? '',
      item.claimStatus ?? '',
      item.discrepancyStatus ?? '',
      item.bookingChannel,
      item.bookedByStaffName ?? '',
      item.counterPaymentMode ?? '',
      item.counterPaymentRef ?? '',
      row.hubBinLocation ?? '',
      String(row.pieceCount),
      String(row.isFragile),
      String(row.isCritical),
      row.deliveryVerificationMode,
      row.tamperEvidentSealNo ?? '',
      String(row.insuranceOpted),
      fromPaise(toPaise(row.insuranceFeeInr)),
      fromPaise(toPaise(row.handlingSecurityFeeInr)),
      fromPaise(toPaise(row.odaFeeInr)),
      fromPaise(toPaise(row.oversizeFeeInr)),
      item.createdAt,
    ];
  });

  const dateTag = new Date().toISOString().slice(0, 10);
  return {
    filename: `admin-shipments-${dateTag}.csv`,
    csv: serializeCsv(EXPORT_HEADERS, csvRows),
  };
}

export const adminCancelShipmentSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Cancellation reason must be at least 3 characters')
    .max(300),
});

interface LockedAdminCancelRow {
  id: string;
  order_number: string;
  user_id: string;
  carrier_id: string;
  awb_number: string | null;
  customer_price_inr: Prisma.Decimal;
  canonical_status: CanonicalStatus;
  booking_channel: BookingChannel;
  external_order_id: string | null;
}

interface LockedHoldDiscrepancyRow {
  id: string;
  user_id: string;
  differential_inr: Prisma.Decimal;
  status: DiscrepancyStatus;
}

const CANCELLABLE_ADMIN_STATUSES = new Set<CanonicalStatus>([
  'BOOKED',
  'LABEL_GENERATED',
  'RECEIVED_AT_HUB',
]);

/**
 * Super Admin audited cancellation + full refund before carrier handover.
 * Delegates `HUB_COUNTER` orders to `cancelHubCounterBooking`; handles `PORTAL` / `BULK_CSV`
 * atomically with discrepancy hold release, wallet refund, audit log, owner notification, and tracking cache invalidation.
 */
export async function cancelAdminShipment(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  shipmentId: string,
  input: z.infer<typeof adminCancelShipmentSchema>,
  deps: { registry?: CarrierRegistry } = {},
): Promise<{ shipment: AdminShipmentDetailDto; refundedInr: string }> {
  const existingMeta = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    select: { id: true, bookingChannel: true },
  });
  if (!existingMeta) {
    throw new AdminShipmentError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
  }

  if (existingMeta.bookingChannel === 'HUB_COUNTER') {
    try {
      const counterRes = await cancelHubCounterBooking(actor, shipmentId, input, deps);
      const detail = await getAdminShipmentDetail(shipmentId);
      return { shipment: detail, refundedInr: counterRes.refundedInr };
    } catch (err) {
      if (err instanceof HubError) {
        throw new AdminShipmentError(err.statusCode, err.code, err.message);
      }
      throw err;
    }
  }

  const outcome = await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<LockedAdminCancelRow[]>`
      SELECT id, order_number, user_id, carrier_id, awb_number, customer_price_inr,
             canonical_status, booking_channel, external_order_id
      FROM shipments
      WHERE id = ${shipmentId}::uuid
      FOR UPDATE
    `;
    if (lockedRows.length === 0) {
      throw new AdminShipmentError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
    }
    const row = lockedRows[0];

    if (row.canonical_status === 'CANCELLED') {
      throw new AdminShipmentError(409, 'ALREADY_CANCELLED', 'Shipment is already cancelled');
    }

    const manifested = await tx.manifestShipment.findFirst({
      where: { shipmentId: row.id },
      select: { id: true },
    });
    if (manifested) {
      throw new AdminShipmentError(
        409,
        'ALREADY_MANIFESTED',
        'Cannot cancel a shipment already consolidated into a carrier manifest',
      );
    }

    if (!CANCELLABLE_ADMIN_STATUSES.has(row.canonical_status)) {
      throw new AdminShipmentError(
        409,
        'CANCELLATION_NOT_ALLOWED',
        `Cannot cancel shipment in ${row.canonical_status} status`,
      );
    }

    if (row.awb_number) {
      const carrier = await tx.carrier.findUnique({
        where: { id: row.carrier_id },
        include: { config: true, rateCards: true },
      });
      if (carrier && carrier.config) {
        const adapter = resolveCarrierAdapter(
          carrier as CarrierWithConfigAndCards,
          deps.registry,
        );
        if (adapter) {
          const cancelRes = await adapter.cancelShipment(row.awb_number);
          if (!cancelRes.success) {
            throw new AdminShipmentError(502, 'CARRIER_CANCEL_FAILED', cancelRes.message);
          }
        }
      }
    }

    // Release any open/disputed weight discrepancy hold atomically before crediting refund
    const openDiscs = await tx.$queryRaw<LockedHoldDiscrepancyRow[]>`
      SELECT id, user_id, differential_inr, status
      FROM weight_discrepancies
      WHERE shipment_id = ${row.id}::uuid
      FOR UPDATE
    `;
    let releasedHoldInr: string | null = null;
    if (
      openDiscs.length > 0 &&
      (openDiscs[0].status === 'OPEN' || openDiscs[0].status === 'DISPUTED')
    ) {
      const disc = openDiscs[0];
      const holdInr = toPaise(disc.differential_inr) / 100;
      await releaseWalletHold({
        userId: disc.user_id,
        amountInr: holdInr,
        tx,
      });
      releasedHoldInr = fromPaise(toPaise(disc.differential_inr));
      await tx.weightDiscrepancy.update({
        where: { id: disc.id },
        data: {
          status: 'RESOLVED_WAIVED',
          resolvedBy: actor.userId,
          resolvedAt: new Date(),
          resolutionNotes: `Waived on Admin shipment cancellation: ${input.reason}`,
        },
      });
    }

    const splitReversal = await reversePartnerSplitOnCancel(
      tx,
      { id: row.id, orderNumber: row.order_number },
      input.reason,
      actor.userId,
    );

    const shouldRefundWallet =
      !splitReversal.hasSplit || splitReversal.paymentFlow === 'VENDOR_WALLET';

    const refundPaise = shouldRefundWallet ? toPaise(row.customer_price_inr) : 0;
    const refundInr = refundPaise / 100;
    const refundedStr = fromPaise(refundPaise);

    if (shouldRefundWallet && refundPaise > 0) {
      await creditWallet({
        userId: row.user_id,
        amountInr: refundInr,
        category: 'CANCELLATION_REFUND',
        idempotencyKey: `admin-cancel:${row.id}`,
        referenceId: row.order_number,
        tx,
      });
    }

    await tx.shipment.update({
      where: { id: row.id },
      data: { canonicalStatus: 'CANCELLED' },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: row.id,
        canonicalStatus: 'CANCELLED',
        rawCarrierStatus: 'ADMIN_CANCELLED',
        location: 'Kota Hub, RJ',
        remarks: 'Cancelled by Admin prior to carrier handover',
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'SHIPMENT',
        entityId: row.id,
        action: 'ADMIN_SHIPMENT_CANCEL',
        oldValueJson: { canonicalStatus: row.canonical_status },
        newValueJson: {
          canonicalStatus: 'CANCELLED',
          reason: input.reason,
          refundedInr: refundedStr,
          ...(releasedHoldInr ? { releasedHoldInr } : {}),
          ...(splitReversal.pgRefundRef ? { pgRefundRef: splitReversal.pgRefundRef } : {}),
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    await tx.notification.create({
      data: {
        userId: row.user_id,
        type: 'CLAIM_UPDATE',
        title: `Shipment Cancelled — ${row.order_number}`,
        message: `Admin cancelled ${row.order_number} (${input.reason}).${refundPaise > 0 ? ` ₹${refundedStr} refunded to your wallet.` : ''}${releasedHoldInr ? ` Weight hold ₹${releasedHoldInr} released.` : ''}`,
        referenceId: row.order_number,
      },
    });

    return {
      userId: row.user_id,
      bookingChannel: row.booking_channel,
      externalOrderId: row.external_order_id,
      orderNumber: row.order_number,
      awbNumber: row.awb_number,
      refundedInr: refundedStr,
      pgRefundRef: splitReversal.pgRefundRef,
    };
  });

  await invalidateTrackingCache([outcome.orderNumber, outcome.awbNumber]);

  if (outcome.bookingChannel === 'PARTNER_API') {
    await emitPartnerWebhookBestEffort({
      vendorUserId: outcome.userId,
      eventType: 'shipment.cancelled',
      data: {
        shipmentId,
        externalOrderId: outcome.externalOrderId,
        orderNumber: outcome.orderNumber,
        awbNumber: outcome.awbNumber,
        canonicalStatus: 'CANCELLED',
        ...(outcome.pgRefundRef ? { pgRefundRef: outcome.pgRefundRef } : {}),
      },
    });
  }

  const detail = await getAdminShipmentDetail(shipmentId);
  return { shipment: detail, refundedInr: outcome.refundedInr };
}
