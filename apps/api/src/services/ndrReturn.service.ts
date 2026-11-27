import { Prisma, type CanonicalStatus, type NdrAction, type UserRole } from '@prisma/client';
import {
  NDR_ACTIONS,
  type AddressInfo,
  type CreateShipmentResponseDto,
  type DimensionsCm,
  type NdrCaseDto,
  type ShipmentDto,
  type WalletDto,
} from '@mca/shared';
import { z } from 'zod';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { createStorageAdapter, type IStorageAdapter } from '../storage/storage.adapter';
import { HubError } from './hub.service';
import { generateAndStoreShippingLabel } from './label.service';
import {
  quoteCarrierServiceForShipment,
  resolveCarrierAdapter,
  type CarrierWithConfigAndCards,
} from './rateComparison.service';
import { generateOrderNumber, serializeShipment, ShipmentError } from './shipment.service';
import { applyRtoDebitIfApplicable, invalidateTrackingCache } from './tracking.service';
import { canTransitionStatus, evaluateStatusTransition } from './trackingTransition';
import {
  creditWallet,
  debitWallet,
  fromPaise,
  getWalletSummary,
  toPaise,
} from './wallet.service';

export class NdrError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'NdrError';
  }
}

const PHONE_REGEX = /^[6-9]\d{9}$/;

export const listNdrQuerySchema = z.object({
  status: z.enum(NDR_ACTIONS).optional(),
});

export const ndrActionSchema = z.object({
  action: z.enum(['REATTEMPT', 'RTO']),
  updatedPhone: z
    .preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.string().trim().regex(PHONE_REGEX, 'Phone must be a valid 10-digit Indian mobile number').optional(),
    ),
  updatedInstructions: z
    .preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.string().trim().min(3, 'Instructions must be at least 3 characters').max(500).optional(),
    ),
});

export const rtoScanSchema = z.object({
  identifier: z.string().trim().min(2, 'AWB or Order Number is required').max(80),
});

export const externalReturnSchema = z.object({
  vendorUserId: z.string().uuid('Valid vendorUserId is required'),
  carrierId: z.string().uuid('Valid carrierId is required'),
  externalAwb: z.string().trim().min(3, 'External AWB is required').max(80),
  actualWeightKg: z.coerce
    .number()
    .finite()
    .positive('Actual weight must be greater than 0')
    .max(50000),
  notes: z.string().trim().max(300).optional(),
});

export const reverseReturnSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

type NdrWithShipment = Prisma.NdrCaseGetPayload<{
  include: {
    shipment: {
      select: {
        orderNumber: true;
        awbNumber: true;
        carrier: { select: { code: true; name: true } };
      };
    };
  };
}>;

export function serializeNdrCase(row: NdrWithShipment): NdrCaseDto {
  return {
    id: row.id,
    shipmentId: row.shipmentId,
    orderNumber: row.shipment.orderNumber,
    awbNumber: row.shipment.awbNumber,
    carrierCode: row.shipment.carrier.code,
    carrierName: row.shipment.carrier.name,
    reasonCode: row.reasonCode,
    attemptCount: row.attemptCount,
    actionTaken: row.actionTaken,
    updatedPhone: row.updatedPhone,
    updatedInstructions: row.updatedInstructions,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listNdrCasesForActor(
  actor: { userId: string; role: UserRole },
  status?: NdrAction,
): Promise<NdrCaseDto[]> {
  const isStaff = actor.role === 'SUPER_ADMIN' || actor.role === 'HUB_OPERATOR';
  const rows = await prisma.ndrCase.findMany({
    where: {
      ...(isStaff ? {} : { shipment: { userId: actor.userId } }),
      ...(status ? { actionTaken: status } : {}),
    },
    include: {
      shipment: {
        select: {
          orderNumber: true,
          awbNumber: true,
          carrier: { select: { code: true, name: true } },
        },
      },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  return rows.map(serializeNdrCase);
}

interface LockedNdrRow {
  id: string;
  shipment_id: string;
  action_taken: NdrAction;
  reason_code: string;
}

interface LockedShipmentForNdr {
  id: string;
  order_number: string;
  user_id: string;
  awb_number: string | null;
  canonical_status: CanonicalStatus;
}

/**
 * Resolves a `PENDING` NDR case (`REATTEMPT` or `RTO`) under `FOR UPDATE` row locks
 * on both `ndr_cases` and `shipments`.
 */
export async function submitNdrAction(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  ndrId: string,
  input: z.infer<typeof ndrActionSchema>,
): Promise<{ ndrCase: NdrCaseDto; shipmentStatus: CanonicalStatus }> {
  let cacheIds: Array<string | null> = [];

  const result = await prisma.$transaction(async (tx) => {
    const ndrRows = await tx.$queryRaw<LockedNdrRow[]>`
      SELECT id, shipment_id, action_taken, reason_code
      FROM ndr_cases
      WHERE id = ${ndrId}::uuid
      FOR UPDATE
    `;
    if (ndrRows.length === 0) {
      throw new NdrError(404, 'NDR_NOT_FOUND', 'NDR case not found');
    }
    const ndr = ndrRows[0];

    const shipRows = await tx.$queryRaw<LockedShipmentForNdr[]>`
      SELECT id, order_number, user_id, awb_number, canonical_status
      FROM shipments
      WHERE id = ${ndr.shipment_id}::uuid
      FOR UPDATE
    `;
    if (shipRows.length === 0) {
      throw new NdrError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
    }
    const shipment = shipRows[0];

    const isStaff = actor.role === 'SUPER_ADMIN' || actor.role === 'HUB_OPERATOR';
    if (!isStaff && shipment.user_id !== actor.userId) {
      throw new NdrError(403, 'FORBIDDEN', 'You do not have permission to act on this NDR case');
    }

    if (ndr.action_taken !== 'PENDING') {
      throw new NdrError(
        409,
        'NDR_ALREADY_ACTIONED',
        `NDR case already resolved with action ${ndr.action_taken}`,
      );
    }

    const now = new Date();
    let nextShipmentStatus: CanonicalStatus = shipment.canonical_status;

    if (input.action === 'RTO') {
      const transition = evaluateStatusTransition(shipment.canonical_status, 'RTO_INITIATED');
      if (transition.shouldUpdateShipmentStatus) {
        nextShipmentStatus = transition.nextStatus;
        await tx.shipment.update({
          where: { id: shipment.id },
          data: {
            canonicalStatus: nextShipmentStatus,
            lastTrackedAt: now,
          },
        });
      }
      await tx.trackingEvent.create({
        data: {
          shipmentId: shipment.id,
          canonicalStatus: nextShipmentStatus,
          rawCarrierStatus: 'NDR_RTO_REQUESTED',
          location: 'Kota Hub, RJ',
          remarks: input.updatedInstructions
            ? `RTO requested via NDR panel (${input.updatedInstructions})`
            : 'RTO initiated via NDR panel',
          eventTimestamp: now,
          source: 'HUB_SCAN',
        },
      });
    } else {
      const phoneNote = input.updatedPhone ? `Alt phone: ${input.updatedPhone}` : '';
      const instrNote = input.updatedInstructions ?? '';
      const combined = [phoneNote, instrNote].filter(Boolean).join(' • ');
      await tx.trackingEvent.create({
        data: {
          shipmentId: shipment.id,
          canonicalStatus: shipment.canonical_status,
          rawCarrierStatus: 'NDR_REATTEMPT_REQUESTED',
          location: 'Kota Hub, RJ',
          remarks: combined
            ? `Delivery reattempt requested (${combined})`
            : 'Delivery reattempt requested',
          eventTimestamp: now,
          source: 'HUB_SCAN',
        },
      });
    }

    const updatedNdr = await tx.ndrCase.update({
      where: { id: ndr.id },
      data: {
        actionTaken: input.action,
        updatedPhone: input.updatedPhone ?? null,
        updatedInstructions: input.updatedInstructions ?? null,
        resolvedAt: now,
      },
      include: {
        shipment: {
          select: {
            orderNumber: true,
            awbNumber: true,
            carrier: { select: { code: true, name: true } },
          },
        },
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'NDR_CASE',
        entityId: ndr.id,
        action: `NDR_${input.action}`,
        oldValueJson: { actionTaken: ndr.action_taken, shipmentStatus: shipment.canonical_status },
        newValueJson: {
          actionTaken: input.action,
          shipmentStatus: nextShipmentStatus,
          updatedPhone: input.updatedPhone ?? null,
          updatedInstructions: input.updatedInstructions ?? null,
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    cacheIds = [shipment.order_number, shipment.awb_number];
    return {
      ndrCase: serializeNdrCase(updatedNdr),
      shipmentStatus: nextShipmentStatus,
    };
  });

  await invalidateTrackingCache(cacheIds);
  return result;
}

interface LockedShipmentForRto {
  id: string;
  order_number: string;
  user_id: string;
  carrier_id: string;
  awb_number: string | null;
  customer_price_inr: Prisma.Decimal;
  cod_fee_inr: Prisma.Decimal | null;
  canonical_status: CanonicalStatus;
}

/**
 * Hub Operator scans a returning RTO parcel into Kota Hub:
 * transitions to `RTO_RECEIVED_AT_HUB` and idempotently debits RTO freight (`rto:${shipment.id}`).
 */
export async function scanRtoInward(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  identifier: string,
): Promise<{ shipment: ShipmentDto; rtoDebitedInr: string | null }> {
  const trimmed = identifier.trim();
  const outcome = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedShipmentForRto[]>`
      SELECT id, order_number, user_id, carrier_id, awb_number,
             customer_price_inr, cod_fee_inr, canonical_status
      FROM shipments
      WHERE LOWER(awb_number) = LOWER(${trimmed})
         OR LOWER(order_number) = LOWER(${trimmed})
      FOR UPDATE
    `;

    if (rows.length === 0) {
      throw new HubError(404, 'SHIPMENT_NOT_FOUND', `No shipment found for "${trimmed}"`);
    }
    const row = rows[0];

    if (!canTransitionStatus(row.canonical_status, 'RTO_RECEIVED_AT_HUB')) {
      throw new HubError(
        409,
        'INVALID_RTO_INWARD_STATUS',
        `Shipment ${row.awb_number ?? row.order_number} cannot enter RTO_RECEIVED_AT_HUB from ${row.canonical_status}`,
      );
    }

    const config = await tx.carrierConfig.findUnique({
      where: { carrierId: row.carrier_id },
    });
    const rtoDebitedInr = config
      ? await applyRtoDebitIfApplicable(
          tx,
          {
            id: row.id,
            orderNumber: row.order_number,
            userId: row.user_id,
            awbNumber: row.awb_number,
            customerPriceInr: row.customer_price_inr,
            codFeeInr: row.cod_fee_inr,
          },
          config.rtoChargePct,
        )
      : null;

    const now = new Date();
    const updated = await tx.shipment.update({
      where: { id: row.id },
      data: {
        canonicalStatus: 'RTO_RECEIVED_AT_HUB',
        lastTrackedAt: now,
      },
      include: { carrier: { select: { code: true, name: true } } },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: row.id,
        canonicalStatus: 'RTO_RECEIVED_AT_HUB',
        rawCarrierStatus: 'RTO_HUB_INWARD',
        location: 'Kota Hub, RJ',
        remarks: rtoDebitedInr
          ? `RTO parcel received at Kota Hub (₹${rtoDebitedInr} RTO charge applied)`
          : 'RTO parcel received at Kota Hub',
        eventTimestamp: now,
        source: 'HUB_SCAN',
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'HUB_SCAN',
        entityId: row.id,
        action: 'RTO_INWARD_SCAN',
        oldValueJson: { canonicalStatus: row.canonical_status },
        newValueJson: { canonicalStatus: 'RTO_RECEIVED_AT_HUB', rtoDebitedInr },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    return { shipment: serializeShipment(updated), rtoDebitedInr };
  });

  await invalidateTrackingCache([outcome.shipment.orderNumber, outcome.shipment.awbNumber]);
  return outcome;
}

/**
 * Hub Operator records physical handover of an `RTO_RECEIVED_AT_HUB` parcel back to the vendor.
 */
export async function handoverRtoToVendor(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  identifier: string,
): Promise<{ shipment: ShipmentDto }> {
  const trimmed = identifier.trim();
  const outcome = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedShipmentForRto[]>`
      SELECT id, order_number, user_id, carrier_id, awb_number,
             customer_price_inr, cod_fee_inr, canonical_status
      FROM shipments
      WHERE LOWER(awb_number) = LOWER(${trimmed})
         OR LOWER(order_number) = LOWER(${trimmed})
      FOR UPDATE
    `;

    if (rows.length === 0) {
      throw new HubError(404, 'SHIPMENT_NOT_FOUND', `No shipment found for "${trimmed}"`);
    }
    const row = rows[0];

    if (row.canonical_status !== 'RTO_RECEIVED_AT_HUB') {
      throw new HubError(
        409,
        'INVALID_RTO_HANDOVER_STATUS',
        `Shipment ${row.awb_number ?? row.order_number} must be in RTO_RECEIVED_AT_HUB status (currently ${row.canonical_status})`,
      );
    }

    const now = new Date();
    const updated = await tx.shipment.update({
      where: { id: row.id },
      data: {
        canonicalStatus: 'RTO_DELIVERED_TO_VENDOR',
        lastTrackedAt: now,
      },
      include: { carrier: { select: { code: true, name: true } } },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: row.id,
        canonicalStatus: 'RTO_DELIVERED_TO_VENDOR',
        rawCarrierStatus: 'RTO_DELIVERED_TO_VENDOR',
        location: 'Kota Hub, RJ',
        remarks: 'RTO parcel handed over to vendor from Kota Hub',
        eventTimestamp: now,
        source: 'HUB_SCAN',
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'HUB_SCAN',
        entityId: row.id,
        action: 'RTO_VENDOR_HANDOVER',
        oldValueJson: { canonicalStatus: row.canonical_status },
        newValueJson: { canonicalStatus: 'RTO_DELIVERED_TO_VENDOR' },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    return { shipment: serializeShipment(updated) };
  });

  await invalidateTrackingCache([outcome.shipment.orderNumber, outcome.shipment.awbNumber]);
  return outcome;
}

/**
 * External Vendor-Label Consolidation (`FR-RET-03`):
 * Logs marketplace-generated return parcels at Kota Hub, bills `hubHandlingFee + GST`,
 * and enters `RECEIVED_AT_HUB` for Slice 5 carrier manifest consolidation.
 */
export async function intakeExternalVendorReturn(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  input: z.infer<typeof externalReturnSchema>,
): Promise<{ shipment: ShipmentDto; chargedInr: string; wallet: WalletDto }> {
  const externalAwb = input.externalAwb.trim();

  const outcome = await prisma.$transaction(async (tx) => {
    const duplicate = await tx.shipment.findFirst({
      where: {
        OR: [
          { externalLabelRef: { equals: externalAwb, mode: 'insensitive' } },
          { awbNumber: { equals: externalAwb, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new HubError(
        409,
        'DUPLICATE_EXTERNAL_AWB',
        `External AWB "${externalAwb}" is already logged`,
      );
    }

    const [vendor, carrier] = await Promise.all([
      tx.user.findUnique({
        where: { id: input.vendorUserId },
        include: { vendorProfile: true },
      }),
      tx.carrier.findUnique({
        where: { id: input.carrierId },
        include: { config: true },
      }),
    ]);

    if (!vendor || !vendor.isActive) {
      throw new HubError(404, 'VENDOR_NOT_FOUND', 'Vendor account not found or inactive');
    }
    if (!carrier || !carrier.config) {
      throw new HubError(404, 'CARRIER_NOT_FOUND', 'Carrier configuration not found');
    }

    const feePaise = toPaise(carrier.config.hubHandlingFee);
    const gstBps = Math.round(env.gstRatePct * 100);
    const gstPaise = Math.round((feePaise * gstBps) / 10000);
    const totalPaise = feePaise + gstPaise;
    const chargedInr = fromPaise(totalPaise);

    const orderNumber = generateOrderNumber();

    let walletDto: WalletDto;
    if (totalPaise > 0) {
      const debitRes = await debitWallet({
        userId: vendor.id,
        amountInr: totalPaise / 100,
        category: 'HUB_HANDLING',
        idempotencyKey: `ext-return:${carrier.id}:${externalAwb.toUpperCase()}`,
        referenceId: orderNumber,
        allowNegative: true,
        tx,
      });
      walletDto = debitRes.wallet;
    } else {
      walletDto = await getWalletSummary(vendor.id);
    }

    const pickupFallback = (vendor.vendorProfile?.pickupAddressJson ?? {
      name: vendor.name,
      phone: vendor.phone,
      line1: 'Kota Hub Transit',
      city: 'Kota',
      state: 'Rajasthan',
      pincode: env.kotaHubPincode,
    }) as Prisma.InputJsonValue;

    const now = new Date();
    const created = await tx.shipment.create({
      data: {
        orderNumber,
        userId: vendor.id,
        carrierId: carrier.id,
        awbNumber: externalAwb,
        direction: 'REVERSE',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '0.00',
        originJson: {
          name: 'Marketplace Return',
          phone: vendor.phone,
          line1: 'Kota Hub Intake',
          city: 'Kota',
          state: 'Rajasthan',
          pincode: env.kotaHubPincode,
        },
        destJson: pickupFallback,
        declaredWeightKg: input.actualWeightKg.toFixed(3),
        chargeableWeightKg: input.actualWeightKg.toFixed(3),
        actualHubWeightKg: input.actualWeightKg.toFixed(3),
        carrierCostInr: '0.00',
        customerPriceInr: chargedInr,
        gstInr: fromPaise(gstPaise),
        canonicalStatus: 'RECEIVED_AT_HUB',
        isExternalReturn: true,
        externalLabelRef: externalAwb,
        lastTrackedAt: now,
      },
      include: { carrier: { select: { code: true, name: true } } },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: created.id,
        canonicalStatus: 'RECEIVED_AT_HUB',
        rawCarrierStatus: 'EXT_RETURN_INWARD',
        location: 'Kota Hub, RJ',
        remarks: input.notes
          ? `External vendor-label return logged (${input.notes}); hub fee ₹${chargedInr}`
          : `External vendor-label return logged at Kota Hub; hub fee ₹${chargedInr}`,
        eventTimestamp: now,
        source: 'HUB_SCAN',
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'EXTERNAL_RETURN',
        entityId: created.id,
        action: 'INTAKE',
        newValueJson: {
          orderNumber,
          externalAwb,
          vendorUserId: vendor.id,
          carrierCode: carrier.code,
          chargedInr,
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    return {
      shipment: serializeShipment(created),
      chargedInr,
      wallet: walletDto,
    };
  });

  await invalidateTrackingCache([outcome.shipment.orderNumber, outcome.shipment.awbNumber]);
  return outcome;
}

function normalizeAddress(raw: unknown): AddressInfo {
  const obj = (raw ?? {}) as Record<string, unknown>;
  return {
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name : 'Customer',
    phone: typeof obj.phone === 'string' && obj.phone.trim() ? obj.phone : '9829000000',
    line1: typeof obj.line1 === 'string' && obj.line1.trim() ? obj.line1 : 'Kota Hub',
    line2: typeof obj.line2 === 'string' ? obj.line2 : undefined,
    city: typeof obj.city === 'string' && obj.city.trim() ? obj.city : 'Kota',
    state: typeof obj.state === 'string' && obj.state.trim() ? obj.state : 'Rajasthan',
    pincode: typeof obj.pincode === 'string' && obj.pincode.trim() ? obj.pincode : env.kotaHubPincode,
  };
}

/**
 * Aggregator-Generated Reverse Pickup (`FR-RET-03`):
 * Books a reverse shipment linked to a `DELIVERED` `FORWARD` parent shipment,
 * swaps sender/receiver, debits wallet idempotently, calls `adapter.createReversePickup()`,
 * and generates a 4x6 reverse thermal PDF label.
 */
export async function createReversePickupBooking(
  actor: { userId: string; role: UserRole },
  parentShipmentId: string,
  rawIdempotencyKey: string,
  reason?: string,
  deps: { registry?: CarrierRegistry; storage?: IStorageAdapter } = {},
): Promise<CreateShipmentResponseDto> {
  const idempotencyKey = rawIdempotencyKey.trim();
  if (!idempotencyKey) {
    throw new ShipmentError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required');
  }

  const parentLookup = await prisma.shipment.findUnique({
    where: { id: parentShipmentId },
    select: { id: true, userId: true },
  });
  if (!parentLookup) {
    throw new ShipmentError(404, 'SHIPMENT_NOT_FOUND', 'Parent shipment not found');
  }
  if (actor.role !== 'SUPER_ADMIN' && parentLookup.userId !== actor.userId) {
    throw new ShipmentError(403, 'FORBIDDEN', 'You do not have permission to return this shipment');
  }

  const existingReplay = await prisma.shipment.findUnique({
    where: { userId_idempotencyKey: { userId: parentLookup.userId, idempotencyKey } },
    include: { carrier: { select: { code: true, name: true } } },
  });
  if (existingReplay) {
    if (existingReplay.parentShipmentId !== parentShipmentId || existingReplay.direction !== 'REVERSE') {
      throw new ShipmentError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key already used for a different shipment payload',
      );
    }
    const wallet = await getWalletSummary(parentLookup.userId);
    return {
      shipment: serializeShipment(existingReplay),
      wallet,
      idempotentReplay: true,
    };
  }

  const tx1 = await prisma.$transaction(async (tx) => {
    const lockedParents = await tx.$queryRaw<
      Array<{
        id: string;
        order_number: string;
        user_id: string;
        carrier_id: string;
        awb_number: string | null;
        direction: 'FORWARD' | 'REVERSE';
        service_type: 'AIR' | 'SURFACE';
        declared_value: Prisma.Decimal;
        origin_json: Prisma.JsonValue;
        dest_json: Prisma.JsonValue;
        declared_weight_kg: Prisma.Decimal;
        chargeable_weight_kg: Prisma.Decimal;
        actual_hub_weight_kg: Prisma.Decimal | null;
        dimensions_json: Prisma.JsonValue;
        canonical_status: CanonicalStatus;
      }>
    >`
      SELECT id, order_number, user_id, carrier_id, awb_number, direction, service_type,
             declared_value, origin_json, dest_json, declared_weight_kg,
             chargeable_weight_kg, actual_hub_weight_kg, dimensions_json, canonical_status
      FROM shipments
      WHERE id = ${parentShipmentId}::uuid
      FOR UPDATE
    `;

    if (lockedParents.length === 0) {
      throw new ShipmentError(404, 'SHIPMENT_NOT_FOUND', 'Parent shipment not found');
    }
    const parent = lockedParents[0];

    const concurrentReplay = await tx.shipment.findUnique({
      where: { userId_idempotencyKey: { userId: parent.user_id, idempotencyKey } },
      include: { carrier: { select: { code: true, name: true } } },
    });
    if (concurrentReplay) {
      return { replayed: true as const, shipment: concurrentReplay };
    }

    if (parent.direction !== 'FORWARD' || parent.canonical_status !== 'DELIVERED') {
      throw new ShipmentError(
        409,
        'REVERSE_RETURN_NOT_ELIGIBLE',
        `Reverse pickup requires a DELIVERED forward shipment (current: ${parent.direction} / ${parent.canonical_status})`,
      );
    }

    const [carrier, owner] = await Promise.all([
      tx.carrier.findUnique({
        where: { id: parent.carrier_id },
        include: { config: true, rateCards: true },
      }),
      tx.user.findUnique({
        where: { id: parent.user_id },
        select: { id: true, role: true },
      }),
    ]);

    if (!carrier || !carrier.config || !owner) {
      throw new ShipmentError(400, 'CARRIER_UNAVAILABLE', 'Carrier configuration missing');
    }

    const pickupFrom = normalizeAddress(parent.dest_json);
    const returnTo = normalizeAddress(parent.origin_json);
    const weightKg = Number(parent.actual_hub_weight_kg ?? parent.chargeable_weight_kg);
    const dimensionsCm = (parent.dimensions_json as unknown as DimensionsCm | null) ?? undefined;

    const { quote, pricing } = await quoteCarrierServiceForShipment({
      carrier: carrier as CarrierWithConfigAndCards,
      serviceType: parent.service_type,
      originPincode: pickupFrom.pincode,
      destinationPincode: returnTo.pincode,
      weightKg,
      dimensionsCm,
      paymentMode: 'PREPAID',
      declaredValueInr: Number(parent.declared_value),
      codAmountInr: 0,
      userRole: owner.role,
      registry: deps.registry,
    });

    const orderNumber = generateOrderNumber();

    await debitWallet({
      userId: owner.id,
      amountInr: pricing.finalPriceInr,
      category: 'SHIPMENT_BOOKING',
      idempotencyKey: `booking:${owner.id}:${idempotencyKey}`,
      referenceId: orderNumber,
      tx,
    });

    const created = await tx.shipment.create({
      data: {
        orderNumber,
        userId: owner.id,
        carrierId: carrier.id,
        direction: 'REVERSE',
        serviceType: parent.service_type,
        fulfillmentMode: 'PICKUP',
        paymentMode: 'PREPAID',
        declaredValue: Number(parent.declared_value).toFixed(2),
        originJson: pickupFrom as unknown as Prisma.InputJsonValue,
        destJson: returnTo as unknown as Prisma.InputJsonValue,
        declaredWeightKg: weightKg.toFixed(3),
        dimensionsJson: dimensionsCm
          ? (dimensionsCm as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        chargeableWeightKg: quote.chargeableWeightKg.toFixed(3),
        carrierCostInr: pricing.carrierCostInr.toFixed(2),
        codFeeInr: '0.00',
        customerPriceInr: pricing.finalPriceInr.toFixed(2),
        gstInr: pricing.gstInr.toFixed(2),
        passThroughEdd: quote.passThroughEdd,
        canonicalStatus: 'BOOKED',
        idempotencyKey,
        parentShipmentId: parent.id,
      },
      include: { carrier: { select: { code: true, name: true } } },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: created.id,
        canonicalStatus: 'BOOKED',
        rawCarrierStatus: 'REVERSE_BOOKED',
        location: pickupFrom.city,
        remarks: reason
          ? `Reverse pickup booked for ${parent.order_number} (${reason})`
          : `Reverse pickup booked for ${parent.order_number}`,
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    return {
      replayed: false as const,
      shipment: created,
      carrier,
      parentOrderNumber: parent.order_number,
      parentAwbNumber: parent.awb_number ?? parent.order_number,
      pickupFrom,
      returnTo,
      weightKg: quote.chargeableWeightKg,
      dimensionsCm,
      pricing,
      passThroughEdd: quote.passThroughEdd,
    };
  });

  if (tx1.replayed) {
    const wallet = await getWalletSummary(parentLookup.userId);
    return {
      shipment: serializeShipment(tx1.shipment),
      wallet,
      idempotentReplay: true,
    };
  }

  const booked = tx1.shipment;
  const adapter = resolveCarrierAdapter(tx1.carrier as CarrierWithConfigAndCards, deps.registry);

  let creation;
  try {
    if (!adapter) {
      throw new Error(`No carrier adapter available for ${tx1.carrier.code}`);
    }
    creation = await adapter.createReversePickup({
      parentOrderNumber: tx1.parentOrderNumber,
      parentAwbNumber: tx1.parentAwbNumber,
      weightKg: tx1.weightKg,
      dimensionsCm: tx1.dimensionsCm,
      declaredValueInr: Number(booked.declaredValue),
      pickupFrom: tx1.pickupFrom,
      returnTo: tx1.returnTo,
      reason,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Carrier reverse pickup failed';
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${booked.id}::uuid FOR UPDATE`;
      await tx.shipment.update({
        where: { id: booked.id },
        data: { canonicalStatus: 'CANCELLED' },
      });
      await tx.trackingEvent.create({
        data: {
          shipmentId: booked.id,
          canonicalStatus: 'CANCELLED',
          rawCarrierStatus: 'CARRIER_BOOKING_FAILED',
          location: 'Kota Hub, RJ',
          remarks: `Reverse pickup failed (${errMsg}); payment reversed to wallet`,
          eventTimestamp: new Date(),
          source: 'HUB_SCAN',
        },
      });
      await creditWallet({
        userId: booked.userId,
        amountInr: tx1.pricing.finalPriceInr,
        category: 'BOOKING_REVERSAL',
        idempotencyKey: `reversal:${booked.id}`,
        referenceId: booked.id,
        tx,
      });
    });

    throw new ShipmentError(
      502,
      'CARRIER_BOOKING_FAILED',
      `Reverse pickup failed and funds were reversed to wallet: ${errMsg}`,
    );
  }

  const storage = deps.storage ?? createStorageAdapter();
  const { storageKey } = await generateAndStoreShippingLabel(
    {
      orderNumber: booked.orderNumber,
      awbNumber: creation.awbNumber,
      carrierName: tx1.carrier.name,
      carrierCode: tx1.carrier.code,
      serviceType: booked.serviceType,
      fulfillmentMode: 'PICKUP',
      paymentMode: 'PREPAID',
      codAmountInr: null,
      declaredValueInr: Number(booked.declaredValue).toFixed(2),
      ewayBillNo: null,
      declaredWeightKg: Number(booked.declaredWeightKg).toFixed(3),
      chargeableWeightKg: Number(booked.chargeableWeightKg).toFixed(3),
      routingCode: creation.routingCode ?? null,
      origin: tx1.pickupFrom,
      destination: tx1.returnTo,
    },
    storage,
  );

  const finalized = await prisma.$transaction(async (tx) => {
    const updated = await tx.shipment.update({
      where: { id: booked.id },
      data: {
        awbNumber: creation.awbNumber,
        routingCode: creation.routingCode ?? null,
        labelUrl: storageKey,
        passThroughEdd: creation.passThroughEdd ?? tx1.passThroughEdd,
        canonicalStatus: 'LABEL_GENERATED',
      },
      include: { carrier: { select: { code: true, name: true } } },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: booked.id,
        canonicalStatus: 'LABEL_GENERATED',
        rawCarrierStatus: 'REVERSE_LABEL_GENERATED',
        location: tx1.pickupFrom.city,
        remarks: `Reverse AWB ${creation.awbNumber} & 4x6 label generated`,
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    return updated;
  });

  const wallet = await getWalletSummary(booked.userId);
  return {
    shipment: serializeShipment(finalized),
    wallet,
    idempotentReplay: false,
  };
}
