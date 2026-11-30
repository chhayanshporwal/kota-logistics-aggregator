import {
  Prisma,
  type CanonicalStatus,
  type DeliveryVerificationMode,
  type UserRole,
} from '@prisma/client';
import {
  CANONICAL_STATUSES,
  type AddressInfo,
  type DimensionsCm,
  type HubParcelOperationalDetailDto,
  type HubParcelSearchItemDto,
  type HubParcelSearchResponseDto,
  type HubPendingInwardItemDto,
  type HubPendingInwardResponseDto,
  type ShipmentDto,
  type WalletDto,
  type WeightDiscrepancyDto,
} from '@mca/shared';
import { z } from 'zod';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import { computeChargeableWeight } from '../carriers/rateCard.service';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { serializeDiscrepancy } from './discrepancy.service';
import {
  buildWeightRules,
  quoteCarrierServiceForShipment,
  type CarrierWithConfigAndCards,
} from './rateComparison.service';
import { serializeShipment } from './shipment.service';
import { emitPartnerWebhookBestEffort } from './partnerWebhook.service';
import { invalidateTrackingCache } from './tracking.service';
import { getWalletSummary, holdWalletAmount, toPaise } from './wallet.service';

export class HubError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HubError';
  }
}

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

export const inwardScanSchema = z
  .object({
    identifier: z.string().trim().min(2, 'AWB or Order Number is required').max(80),
    actualWeightKg: z.coerce
      .number()
      .finite()
      .positive('Actual weight must be greater than 0')
      .max(50000),
    lengthCm: z.coerce.number().finite().positive().max(1000).optional(),
    widthCm: z.coerce.number().finite().positive().max(1000).optional(),
    heightCm: z.coerce.number().finite().positive().max(1000).optional(),
    hubBinLocation: z.preprocess(emptyToUndefined, z.string().trim().max(40).optional()),
    tamperEvidentSealNo: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
  })
  .refine(
    (d) => {
      const provided = [d.lengthCm, d.widthCm, d.heightCm].filter((v) => v !== undefined).length;
      return provided === 0 || provided === 3;
    },
    {
      message: 'Provide all three dimensions (lengthCm, widthCm, heightCm) or omit all three',
      path: ['lengthCm'],
    },
  );

export type ValidatedInwardScanInput = z.infer<typeof inwardScanSchema>;

interface LockedShipmentForHubScan {
  id: string;
  order_number: string;
  user_id: string;
  carrier_id: string;
  awb_number: string | null;
  service_type: 'AIR' | 'SURFACE';
  payment_mode: 'PREPAID' | 'COD';
  cod_amount: Prisma.Decimal | null;
  declared_value: Prisma.Decimal;
  origin_json: Prisma.JsonValue;
  dest_json: Prisma.JsonValue;
  declared_weight_kg: Prisma.Decimal;
  chargeable_weight_kg: Prisma.Decimal;
  customer_price_inr: Prisma.Decimal;
  canonical_status: CanonicalStatus;
  hub_bin_location: string | null;
  tamper_evident_seal_no: string | null;
  is_fragile: boolean;
  is_critical: boolean;
  is_oda_pincode: boolean;
  delivery_verification_mode: DeliveryVerificationMode;
  insurance_opted: boolean;
}

export interface InwardScanResponseDto {
  shipment: ShipmentDto;
  actualChargeableKg: string;
  discrepancy: WeightDiscrepancyDto | null;
  wallet: WalletDto | null;
}

/**
 * Kota Hub inward barcode scan & actual weight/dimension audit:
 * - Locks shipment row (`SELECT ... FOR UPDATE`), allows only `BOOKED` / `LABEL_GENERATED`
 * - Computes actual chargeable weight via live `carrier_configs`
 * - Flags `WeightDiscrepancy` + places atomic `Wallet.holdAmountInr` hold when overweight beyond tolerance
 */
export async function scanParcelInward(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  input: ValidatedInwardScanInput,
  deps: { registry?: CarrierRegistry } = {},
): Promise<InwardScanResponseDto> {
  const identifier = input.identifier.trim();
  const dimensionsCm: DimensionsCm | undefined =
    input.lengthCm !== undefined && input.widthCm !== undefined && input.heightCm !== undefined
      ? { length: input.lengthCm, width: input.widthCm, height: input.heightCm }
      : undefined;

  const outcome = await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<LockedShipmentForHubScan[]>`
      SELECT id, order_number, user_id, carrier_id, awb_number, service_type,
             payment_mode, cod_amount, declared_value, origin_json, dest_json,
             declared_weight_kg, chargeable_weight_kg, customer_price_inr, canonical_status,
             hub_bin_location, tamper_evident_seal_no, is_fragile, is_critical,
             is_oda_pincode, delivery_verification_mode, insurance_opted
      FROM shipments
      WHERE LOWER(awb_number) = LOWER(${identifier})
         OR LOWER(order_number) = LOWER(${identifier})
      FOR UPDATE
    `;

    if (lockedRows.length === 0) {
      throw new HubError(404, 'SHIPMENT_NOT_FOUND', `No shipment found for "${identifier}"`);
    }

    const row = lockedRows[0];

    if (row.canonical_status !== 'BOOKED' && row.canonical_status !== 'LABEL_GENERATED') {
      throw new HubError(
        409,
        'INVALID_HUB_INWARD_STATUS',
        `Shipment ${row.awb_number ?? row.order_number} cannot be scanned inward in ${row.canonical_status} status`,
      );
    }

    const [carrier, owner] = await Promise.all([
      tx.carrier.findUnique({
        where: { id: row.carrier_id },
        include: { config: true, rateCards: true },
      }),
      tx.user.findUnique({
        where: { id: row.user_id },
        select: { id: true, role: true },
      }),
    ]);

    if (!carrier || !carrier.config || !owner) {
      throw new HubError(500, 'CARRIER_CONFIG_MISSING', 'Shipment carrier configuration missing');
    }

    const rules = buildWeightRules(carrier as CarrierWithConfigAndCards);
    const actualChargeableKg = computeChargeableWeight(input.actualWeightKg, dimensionsCm, rules);
    const declaredChargeableKg = Number(row.chargeable_weight_kg);

    const actualChargeableMg = Math.round(actualChargeableKg * 1000);
    const declaredChargeableMg = Math.round(declaredChargeableKg * 1000);
    const toleranceMg = Math.round(env.weightDiscrepancyToleranceKg * 1000);

    const now = new Date();
    let createdDiscrepancy: WeightDiscrepancyDto | null = null;
    let updatedWallet: WalletDto | null = null;

    if (actualChargeableMg - declaredChargeableMg > toleranceMg) {
      const origin = row.origin_json as unknown as AddressInfo;
      const dest = row.dest_json as unknown as AddressInfo;

      const recomputed = await quoteCarrierServiceForShipment({
        carrier: carrier as CarrierWithConfigAndCards,
        serviceType: row.service_type,
        originPincode: origin.pincode,
        destinationPincode: dest.pincode,
        weightKg: input.actualWeightKg,
        dimensionsCm,
        paymentMode: row.payment_mode,
        declaredValueInr: Number(row.declared_value),
        codAmountInr: row.cod_amount ? Number(row.cod_amount) : 0,
        userRole: owner.role,
        isFragile: row.is_fragile,
        isCritical: row.is_critical,
        isOdaPincode: row.is_oda_pincode,
        deliveryVerificationMode: row.delivery_verification_mode,
        insuranceOpted: row.insurance_opted,
        registry: deps.registry,
      });

      const actualPricePaise = toPaise(recomputed.pricing.finalPriceInr);
      const declaredPricePaise = toPaise(row.customer_price_inr);
      const diffPaise = Math.max(0, actualPricePaise - declaredPricePaise);

      if (diffPaise > 0) {
        const differentialInr = diffPaise / 100;
        updatedWallet = await holdWalletAmount({
          userId: row.user_id,
          amountInr: differentialInr,
          tx,
        });

        const disputeDeadlineAt = new Date(
          now.getTime() + carrier.config.disputeWindowHrs * 3_600_000,
        );

        const wd = await tx.weightDiscrepancy.create({
          data: {
            shipmentId: row.id,
            userId: row.user_id,
            declaredWeightKg: Number(row.declared_weight_kg).toFixed(3),
            actualWeightKg: input.actualWeightKg.toFixed(3),
            declaredChargeableKg: declaredChargeableKg.toFixed(3),
            actualChargeableKg: actualChargeableKg.toFixed(3),
            differentialInr: differentialInr.toFixed(2),
            status: 'OPEN',
            disputeDeadlineAt,
          },
          include: {
            shipment: { select: { orderNumber: true, awbNumber: true } },
          },
        });
        createdDiscrepancy = serializeDiscrepancy(wd);

        await tx.notification.createMany({
          data: [
            {
              userId: row.user_id,
              type: 'WEIGHT_DISCREPANCY',
              title: `Weight Discrepancy Hold — ${row.order_number}`,
              message: `Kota Hub measured ${actualChargeableKg.toFixed(3)} kg vs declared ${declaredChargeableKg.toFixed(3)} kg. ₹${differentialInr.toFixed(2)} placed on wallet hold. Accept or dispute within ${carrier.config.disputeWindowHrs}h.`,
              referenceId: row.order_number,
            },
            {
              targetRole: 'SUPER_ADMIN',
              type: 'WEIGHT_DISCREPANCY',
              title: `Weight Discrepancy Flagged — ${row.order_number}`,
              message: `AWB ${row.awb_number ?? row.order_number}: declared ${declaredChargeableKg.toFixed(3)} kg, actual ${actualChargeableKg.toFixed(3)} kg (+₹${differentialInr.toFixed(2)} hold).`,
              referenceId: row.order_number,
            },
          ],
        });
      }
    }

    const resolvedBinLocation =
      input.hubBinLocation?.trim() || row.hub_bin_location || `BAY-${carrier.code}`;
    const resolvedSealNo = input.tamperEvidentSealNo?.trim() || row.tamper_evident_seal_no || null;

    const updatedShipment = await tx.shipment.update({
      where: { id: row.id },
      data: {
        actualHubWeightKg: input.actualWeightKg.toFixed(3),
        canonicalStatus: 'RECEIVED_AT_HUB',
        hubBinLocation: resolvedBinLocation,
        tamperEvidentSealNo: resolvedSealNo,
        lastTrackedAt: now,
      },
      include: { carrier: { select: { code: true, name: true } } },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: row.id,
        canonicalStatus: 'RECEIVED_AT_HUB',
        rawCarrierStatus: 'HUB_INWARD',
        location: `Kota Hub (${resolvedBinLocation})`,
        remarks: resolvedSealNo
          ? `Received at Kota Hub | Bin: ${resolvedBinLocation} | Seal: ${resolvedSealNo}`
          : `Received at Kota Hub | Bin: ${resolvedBinLocation}`,
        eventTimestamp: now,
        source: 'HUB_SCAN',
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'HUB_SCAN',
        entityId: row.id,
        action: 'INWARD_SCAN',
        oldValueJson: {
          canonicalStatus: row.canonical_status,
          declaredChargeableKg,
          hubBinLocation: row.hub_bin_location,
        },
        newValueJson: {
          canonicalStatus: 'RECEIVED_AT_HUB',
          actualWeightKg: input.actualWeightKg,
          actualChargeableKg,
          hubBinLocation: resolvedBinLocation,
          tamperEvidentSealNo: resolvedSealNo,
          discrepancyId: createdDiscrepancy?.id ?? null,
          differentialInr: createdDiscrepancy?.differentialInr ?? null,
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    if (!updatedWallet) {
      try {
        updatedWallet = await getWalletSummary(row.user_id);
      } catch {
        updatedWallet = null;
      }
    }

    return {
      shipment: serializeShipment(updatedShipment),
      actualChargeableKg: actualChargeableKg.toFixed(3),
      discrepancy: createdDiscrepancy,
      wallet: updatedWallet,
    };
  });

  await invalidateTrackingCache([outcome.shipment.orderNumber, outcome.shipment.awbNumber]);

  if (outcome.shipment.bookingChannel === 'PARTNER_API') {
    await emitPartnerWebhookBestEffort({
      vendorUserId: outcome.shipment.userId,
      eventType: 'shipment.received_at_hub',
      data: {
        shipmentId: outcome.shipment.id,
        externalOrderId: outcome.shipment.externalOrderId ?? null,
        orderNumber: outcome.shipment.orderNumber,
        awbNumber: outcome.shipment.awbNumber,
        canonicalStatus: outcome.shipment.canonicalStatus,
        actualHubWeightKg: outcome.shipment.actualHubWeightKg,
        hubBinLocation: outcome.shipment.hubBinLocation ?? null,
      },
    });
  }

  return outcome;
}

export const hubPendingInwardQuerySchema = z.object({
  search: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
  carrierId: z.preprocess(emptyToUndefined, z.string().uuid('Invalid carrierId').optional()),
});

export const updateHubBinSchema = z.object({
  hubBinLocation: z.string().trim().min(1, 'Staging bin location is required').max(40),
  tamperEvidentSealNo: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
});

export const hubParcelsQuerySchema = z.object({
  search: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
  status: z.preprocess(emptyToUndefined, z.enum(CANONICAL_STATUSES).optional()),
  carrierId: z.preprocess(emptyToUndefined, z.string().uuid('Invalid carrierId').optional()),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

async function findMatchingShipmentIdsBySearch(term: string): Promise<string[]> {
  const pattern = `%${term}%`;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT s.id
    FROM shipments s
    LEFT JOIN manifest_shipments ms ON ms.shipment_id = s.id
    LEFT JOIN hub_manifests hm ON hm.id = ms.manifest_id
    WHERE s.order_number ILIKE ${pattern}
       OR COALESCE(s.awb_number, '') ILIKE ${pattern}
       OR COALESCE(s.external_order_id, '') ILIKE ${pattern}
       OR COALESCE(s.hub_bin_location, '') ILIKE ${pattern}
       OR COALESCE(s.origin_json->>'name', '') ILIKE ${pattern}
       OR COALESCE(s.origin_json->>'phone', '') ILIKE ${pattern}
       OR COALESCE(s.dest_json->>'name', '') ILIKE ${pattern}
       OR COALESCE(s.dest_json->>'phone', '') ILIKE ${pattern}
       OR COALESCE(s.dest_json->>'pincode', '') ILIKE ${pattern}
       OR COALESCE(hm.manifest_code, '') ILIKE ${pattern}
  `;
  return rows.map((r) => r.id);
}

/**
 * Operational queue of online/portal/bulk bookings expected at Kota Hub (`BOOKED` / `LABEL_GENERATED`).
 * Strictly omits all pricing, wallet, and margin fields.
 */
export async function listHubPendingInward(query: {
  search?: string;
  carrierId?: string;
}): Promise<HubPendingInwardResponseDto> {
  let searchIds: string[] | undefined;
  const term = query.search?.trim();
  if (term) {
    searchIds = await findMatchingShipmentIdsBySearch(term);
    if (searchIds.length === 0) {
      return { items: [], total: 0 };
    }
  }

  const where: Prisma.ShipmentWhereInput = {
    canonicalStatus: { in: ['BOOKED', 'LABEL_GENERATED'] },
    ...(query.carrierId ? { carrierId: query.carrierId } : {}),
    ...(searchIds ? { id: { in: searchIds } } : {}),
  };

  const rows = await prisma.shipment.findMany({
    where,
    select: {
      id: true,
      orderNumber: true,
      awbNumber: true,
      carrierId: true,
      carrier: { select: { code: true, name: true } },
      serviceType: true,
      fulfillmentMode: true,
      canonicalStatus: true,
      paymentMode: true,
      originJson: true,
      destJson: true,
      declaredWeightKg: true,
      chargeableWeightKg: true,
      dimensionsJson: true,
      pieceCount: true,
      isFragile: true,
      isCritical: true,
      isOdaPincode: true,
      deliveryVerificationMode: true,
      specialHandlingNotes: true,
      insuranceOpted: true,
      hubBinLocation: true,
      bookingChannel: true,
      externalOrderId: true,
      pickupAddressJson: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 100,
  });

  const items: HubPendingInwardItemDto[] = rows.map((s) => {
    const origin = s.originJson as unknown as AddressInfo;
    const pickup = (s.pickupAddressJson as unknown as AddressInfo | null) ?? origin;
    const dest = s.destJson as unknown as AddressInfo;
    return {
      id: s.id,
      orderNumber: s.orderNumber,
      awbNumber: s.awbNumber,
      carrierId: s.carrierId,
      carrierCode: s.carrier.code,
      carrierName: s.carrier.name,
      serviceType: s.serviceType,
      fulfillmentMode: s.fulfillmentMode,
      canonicalStatus: s.canonicalStatus,
      paymentMode: s.paymentMode,
      senderName: origin.name ?? '—',
      senderPhone: origin.phone ?? '—',
      originCity: origin.city ?? '—',
      originPincode: origin.pincode ?? '—',
      receiverName: dest.name ?? '—',
      receiverPhone: dest.phone ?? '—',
      destCity: dest.city ?? '—',
      destState: dest.state ?? '—',
      destPincode: dest.pincode ?? '—',
      declaredWeightKg: Number(s.declaredWeightKg).toFixed(3),
      chargeableWeightKg: Number(s.chargeableWeightKg).toFixed(3),
      dimensionsCm: (s.dimensionsJson as unknown as DimensionsCm | null) ?? null,
      pieceCount: s.pieceCount,
      isFragile: s.isFragile,
      isCritical: s.isCritical,
      isOdaPincode: s.isOdaPincode,
      deliveryVerificationMode: s.deliveryVerificationMode,
      specialHandlingNotes: s.specialHandlingNotes,
      insuranceOpted: s.insuranceOpted,
      hubBinLocation: s.hubBinLocation,
      bookingChannel: s.bookingChannel,
      externalOrderId: s.externalOrderId,
      pickupAddress: pickup,
      createdAt: s.createdAt.toISOString(),
    };
  });

  return { items, total: items.length };
}

/**
 * Updates staging bin location (and optional tamper seal) for a parcel currently staged at Kota Hub.
 */
export async function updateHubShipmentBin(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  shipmentId: string,
  input: { hubBinLocation: string; tamperEvidentSealNo?: string },
): Promise<{ shipment: HubParcelOperationalDetailDto }> {
  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<
      Array<{
        id: string;
        canonical_status: CanonicalStatus;
        hub_bin_location: string | null;
        tamper_evident_seal_no: string | null;
        order_number: string;
        awb_number: string | null;
      }>
    >`
      SELECT id, canonical_status, hub_bin_location, tamper_evident_seal_no, order_number, awb_number
      FROM shipments
      WHERE id = ${shipmentId}::uuid
      FOR UPDATE
    `;

    if (locked.length === 0) {
      throw new HubError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
    }
    const row = locked[0];
    if (row.canonical_status !== 'RECEIVED_AT_HUB') {
      throw new HubError(
        409,
        'INVALID_HUB_BIN_STATUS',
        `Staging bin can only be updated while parcel is RECEIVED_AT_HUB (currently ${row.canonical_status})`,
      );
    }

    const nextBin = input.hubBinLocation.trim();
    const nextSeal =
      input.tamperEvidentSealNo !== undefined
        ? input.tamperEvidentSealNo.trim() || null
        : row.tamper_evident_seal_no;

    await tx.shipment.update({
      where: { id: shipmentId },
      data: {
        hubBinLocation: nextBin,
        tamperEvidentSealNo: nextSeal,
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'HUB_SCAN',
        entityId: shipmentId,
        action: 'UPDATE_BIN_LOCATION',
        oldValueJson: {
          hubBinLocation: row.hub_bin_location,
          tamperEvidentSealNo: row.tamper_evident_seal_no,
        },
        newValueJson: {
          hubBinLocation: nextBin,
          tamperEvidentSealNo: nextSeal,
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });
  });

  return getHubParcelOperationalDetail(shipmentId);
}

/**
 * Operational parcel lookup across Kota Hub shipments (strictly omits financials & margins).
 */
export async function listHubParcels(query: {
  search?: string;
  status?: CanonicalStatus;
  carrierId?: string;
  page: number;
  limit: number;
}): Promise<HubParcelSearchResponseDto> {
  let searchIds: string[] | undefined;
  const term = query.search?.trim();
  if (term) {
    searchIds = await findMatchingShipmentIdsBySearch(term);
    if (searchIds.length === 0) {
      return {
        parcels: [],
        pagination: { page: query.page, limit: query.limit, total: 0, totalPages: 0 },
      };
    }
  }

  const where: Prisma.ShipmentWhereInput = {
    ...(query.status ? { canonicalStatus: query.status } : {}),
    ...(query.carrierId ? { carrierId: query.carrierId } : {}),
    ...(searchIds ? { id: { in: searchIds } } : {}),
  };

  const skip = (query.page - 1) * query.limit;
  const [total, rows] = await Promise.all([
    prisma.shipment.count({ where }),
    prisma.shipment.findMany({
      where,
      select: {
        id: true,
        orderNumber: true,
        awbNumber: true,
        carrierId: true,
        carrier: { select: { code: true, name: true } },
        serviceType: true,
        fulfillmentMode: true,
        paymentMode: true,
        canonicalStatus: true,
        bookingChannel: true,
        externalOrderId: true,
        originJson: true,
        pickupAddressJson: true,
        destJson: true,
        declaredWeightKg: true,
        chargeableWeightKg: true,
        actualHubWeightKg: true,
        hubBinLocation: true,
        pieceCount: true,
        isFragile: true,
        isCritical: true,
        isOdaPincode: true,
        deliveryVerificationMode: true,
        tamperEvidentSealNo: true,
        insuranceOpted: true,
        manifests: {
          take: 1,
          orderBy: [{ manifest: { createdAt: 'desc' } }],
          select: { manifest: { select: { manifestCode: true } } },
        },
        createdAt: true,
        updatedAt: true,
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      skip,
      take: query.limit,
    }),
  ]);

  const parcels: HubParcelSearchItemDto[] = rows.map((s) => {
    const origin = s.originJson as unknown as AddressInfo;
    const pickup = (s.pickupAddressJson as unknown as AddressInfo | null) ?? origin;
    const dest = s.destJson as unknown as AddressInfo;
    return {
      id: s.id,
      orderNumber: s.orderNumber,
      awbNumber: s.awbNumber,
      carrierId: s.carrierId,
      carrierCode: s.carrier.code,
      carrierName: s.carrier.name,
      serviceType: s.serviceType,
      fulfillmentMode: s.fulfillmentMode,
      paymentMode: s.paymentMode,
      canonicalStatus: s.canonicalStatus,
      bookingChannel: s.bookingChannel,
      externalOrderId: s.externalOrderId,
      pickupAddress: pickup,
      senderName: origin.name ?? '—',
      senderPhone: origin.phone ?? '—',
      originCity: origin.city ?? '—',
      originPincode: origin.pincode ?? '—',
      receiverName: dest.name ?? '—',
      receiverPhone: dest.phone ?? '—',
      destCity: dest.city ?? '—',
      destState: dest.state ?? '—',
      destPincode: dest.pincode ?? '—',
      declaredWeightKg: Number(s.declaredWeightKg).toFixed(3),
      chargeableWeightKg: Number(s.chargeableWeightKg).toFixed(3),
      actualHubWeightKg: s.actualHubWeightKg ? Number(s.actualHubWeightKg).toFixed(3) : null,
      hubBinLocation: s.hubBinLocation,
      pieceCount: s.pieceCount,
      isFragile: s.isFragile,
      isCritical: s.isCritical,
      isOdaPincode: s.isOdaPincode,
      deliveryVerificationMode: s.deliveryVerificationMode,
      tamperEvidentSealNo: s.tamperEvidentSealNo,
      insuranceOpted: s.insuranceOpted,
      manifestCode: s.manifests[0]?.manifest.manifestCode ?? null,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    };
  });

  return {
    parcels,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

/**
 * Single parcel operational detail for Hub Operators (zero pricing/margins/wallet data).
 */
export async function getHubParcelOperationalDetail(
  shipmentId: string,
): Promise<{ shipment: HubParcelOperationalDetailDto }> {
  const s = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    select: {
      id: true,
      orderNumber: true,
      awbNumber: true,
      direction: true,
      serviceType: true,
      fulfillmentMode: true,
      paymentMode: true,
      canonicalStatus: true,
      bookingChannel: true,
      externalOrderId: true,
      routingCode: true,
      passThroughEdd: true,
      ewayBillNo: true,
      labelUrl: true,
      carrier: { select: { id: true, code: true, name: true } },
      originJson: true,
      pickupAddressJson: true,
      destJson: true,
      declaredWeightKg: true,
      chargeableWeightKg: true,
      actualHubWeightKg: true,
      dimensionsJson: true,
      hubBinLocation: true,
      pieceCount: true,
      isFragile: true,
      isCritical: true,
      isOdaPincode: true,
      deliveryVerificationMode: true,
      specialHandlingNotes: true,
      tamperEvidentSealNo: true,
      insuranceOpted: true,
      manifests: {
        take: 1,
        orderBy: [{ manifest: { createdAt: 'desc' } }],
        select: {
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
      trackingEvents: {
        orderBy: [{ eventTimestamp: 'asc' }, { id: 'asc' }],
      },
      createdAt: true,
      updatedAt: true,
    },
  });

  if (!s) {
    throw new HubError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
  }

  const manifest = s.manifests[0]?.manifest ?? null;

  return {
    shipment: {
      id: s.id,
      orderNumber: s.orderNumber,
      awbNumber: s.awbNumber,
      direction: s.direction,
      serviceType: s.serviceType,
      fulfillmentMode: s.fulfillmentMode,
      paymentMode: s.paymentMode,
      canonicalStatus: s.canonicalStatus,
      bookingChannel: s.bookingChannel,
      routingCode: s.routingCode,
      passThroughEdd: s.passThroughEdd,
      ewayBillNo: s.ewayBillNo,
      labelUrl: s.labelUrl ? `/api/v1/shipments/${s.id}/label` : null,
      carrier: s.carrier,
      origin: s.originJson as unknown as AddressInfo,
      destination: s.destJson as unknown as AddressInfo,
      externalOrderId: s.externalOrderId,
      pickupAddress: (s.pickupAddressJson as unknown as AddressInfo | null) ?? (s.originJson as unknown as AddressInfo),
      declaredWeightKg: Number(s.declaredWeightKg).toFixed(3),
      chargeableWeightKg: Number(s.chargeableWeightKg).toFixed(3),
      actualHubWeightKg: s.actualHubWeightKg ? Number(s.actualHubWeightKg).toFixed(3) : null,
      dimensionsCm: (s.dimensionsJson as unknown as DimensionsCm | null) ?? null,
      hubBinLocation: s.hubBinLocation,
      pieceCount: s.pieceCount,
      isFragile: s.isFragile,
      isCritical: s.isCritical,
      isOdaPincode: s.isOdaPincode,
      deliveryVerificationMode: s.deliveryVerificationMode,
      specialHandlingNotes: s.specialHandlingNotes,
      tamperEvidentSealNo: s.tamperEvidentSealNo,
      insuranceOpted: s.insuranceOpted,
      manifest: manifest
        ? {
            id: manifest.id,
            manifestCode: manifest.manifestCode,
            pickupToken: manifest.pickupToken,
            handedOverAt: manifest.handedOverAt ? manifest.handedOverAt.toISOString() : null,
            createdAt: manifest.createdAt.toISOString(),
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
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    },
  };
}
