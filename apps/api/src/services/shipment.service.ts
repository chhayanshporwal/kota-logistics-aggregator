import { randomBytes } from 'crypto';
import {
  Prisma,
  type BookingChannel,
  type CanonicalStatus,
  type Carrier,
  type Shipment,
  type TrackingEvent,
  type UserRole,
} from '@prisma/client';
import {
  CANONICAL_STATUSES,
  DELIVERY_VERIFICATION_MODES,
  FULFILLMENT_MODES,
  PAYMENT_MODES,
  SERVICE_TYPES,
  SHIPMENT_TYPES,
  type AddressInfo,
  type CarrierCapabilityGapDto,
  type CreateShipmentResponseDto,
  type DimensionsCm,
  type ShipmentCancelResponseDto,
  type ShipmentDto,
  type ShipmentListResponseDto,
  type TrackingEventDto,
} from '@mca/shared';
import { z } from 'zod';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { createStorageAdapter, type IStorageAdapter } from '../storage/storage.adapter';
import { generateAndStoreShippingLabel } from './label.service';
import { ensureInvoiceForShipment } from './invoice.service';
import { reversePartnerSplitOnCancel } from './partnerSplit.service';
import { emitPartnerWebhookBestEffort } from './partnerWebhook.service';
import { PaymentGatewayError, verifyPaymentSignature } from './paymentGateway.stub';
import {
  CarrierCapabilityRejectedError,
  getAuthoritativeQuoteForBooking,
  resolveCarrierAdapter,
  type CarrierWithConfigAndCards,
} from './rateComparison.service';
import { invalidateTrackingCache } from './tracking.service';
import {
  creditWallet,
  debitWallet,
  fromPaise,
  getWalletSummary,
  serializeWallet,
  toPaise,
  WalletError,
} from './wallet.service';

export class ShipmentError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ShipmentError';
  }
}

export const PINCODE_REGEX = /^\d{6}$/;
export const PHONE_REGEX = /^[6-9]\d{9}$/;
export const EWAY_BILL_REGEX = /^\d{12}$/;

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

export const addressSchema = z.object({
  name: z.string().trim().min(2, 'Contact name is required').max(100),
  phone: z.string().trim().regex(PHONE_REGEX, 'Phone must be a valid 10-digit Indian mobile number'),
  line1: z.string().trim().min(3, 'Address line 1 is required').max(200),
  line2: z.preprocess(emptyToUndefined, z.string().trim().max(200).optional()),
  city: z.string().trim().min(2, 'City is required').max(100),
  state: z.string().trim().min(2, 'State is required').max(100),
  pincode: z.string().trim().regex(PINCODE_REGEX, 'Pincode must be a 6-digit Indian pincode'),
});

export const createShipmentSchema = z
  .object({
    carrierCode: z.string().trim().min(1, 'Carrier code is required').max(50),
    serviceType: z.enum(SERVICE_TYPES),
    fulfillmentMode: z.enum(FULFILLMENT_MODES),
    paymentMode: z.enum(PAYMENT_MODES),
    codAmountInr: z.coerce.number().finite().positive('COD amount must be > 0').max(100_000_000).optional(),
    declaredValueInr: z.coerce
      .number()
      .finite()
      .positive('Declared value must be > 0')
      .max(100_000_000),
    ewayBillNo: z.preprocess(emptyToUndefined, z.string().trim().optional()),
    weightKg: z.coerce.number().finite().positive('Weight must be > 0').max(50000),
    dimensionsCm: z
      .object({
        length: z.coerce.number().finite().positive().max(1000),
        width: z.coerce.number().finite().positive().max(1000),
        height: z.coerce.number().finite().positive().max(1000),
      })
      .optional(),
    shipmentType: z.enum(SHIPMENT_TYPES),
    origin: addressSchema,
    destination: addressSchema,
    paymentConfirmation: z
      .object({
        gatewayOrderId: z.string().trim().min(1),
        gatewayPaymentId: z.string().trim().min(1),
        gatewaySignature: z.string().trim().min(1),
      })
      .optional(),
    pieceCount: z.coerce.number().int().min(1).max(500).default(1),
    isFragile: z.boolean().default(false),
    isCritical: z.boolean().default(false),
    isOdaPincode: z.boolean().default(false),
    deliveryVerificationMode: z.enum(DELIVERY_VERIFICATION_MODES).default('STANDARD'),
    specialHandlingNotes: z.preprocess(emptyToUndefined, z.string().trim().max(300).optional()),
    tamperEvidentSealNo: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
    insuranceOpted: z.boolean().default(false),
  })
  .refine((d) => !(d.paymentMode === 'COD' && (d.codAmountInr === undefined || d.codAmountInr <= 0)), {
    message: 'codAmountInr is required and must be positive for COD shipments',
    path: ['codAmountInr'],
  })
  .refine((d) => !(d.paymentMode === 'PREPAID' && d.codAmountInr !== undefined), {
    message: 'codAmountInr is only valid when paymentMode is COD',
    path: ['codAmountInr'],
  })
  .refine((d) => !(d.paymentMode === 'COD' && d.paymentConfirmation !== undefined), {
    message: 'paymentConfirmation is only valid for PREPAID shipments',
    path: ['paymentConfirmation'],
  });

export type ValidatedCreateShipmentInput = z.infer<typeof createShipmentSchema>;

export const listShipmentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(CANONICAL_STATUSES).optional(),
});

type ShipmentWithCarrier = Shipment & {
  carrier: Pick<Carrier, 'code' | 'name'>;
  bookedByStaff?: { name: string } | null;
  trackingEvents?: TrackingEvent[];
};

function serializeTrackingEvent(ev: TrackingEvent): TrackingEventDto {
  return {
    id: ev.id,
    canonicalStatus: ev.canonicalStatus,
    rawCarrierStatus: ev.rawCarrierStatus,
    location: ev.location,
    remarks: ev.remarks,
    eventTimestamp: ev.eventTimestamp.toISOString(),
    source: ev.source,
  };
}

export function serializeShipment(s: ShipmentWithCarrier): ShipmentDto {
  return {
    id: s.id,
    orderNumber: s.orderNumber,
    userId: s.userId,
    carrierId: s.carrierId,
    carrierCode: s.carrier.code,
    carrierName: s.carrier.name,
    awbNumber: s.awbNumber,
    direction: s.direction,
    serviceType: s.serviceType,
    fulfillmentMode: s.fulfillmentMode,
    paymentMode: s.paymentMode,
    codAmount: s.codAmount ? fromPaise(toPaise(s.codAmount)) : null,
    declaredValue: fromPaise(toPaise(s.declaredValue)),
    ewayBillNo: s.ewayBillNo,
    originJson: s.originJson as unknown as AddressInfo,
    destJson: s.destJson as unknown as AddressInfo,
    declaredWeightKg: Number(s.declaredWeightKg).toFixed(3),
    dimensionsJson: (s.dimensionsJson as unknown as DimensionsCm | null) ?? null,
    chargeableWeightKg: Number(s.chargeableWeightKg).toFixed(3),
    actualHubWeightKg: s.actualHubWeightKg ? Number(s.actualHubWeightKg).toFixed(3) : null,
    carrierCostInr: fromPaise(toPaise(s.carrierCostInr)),
    codFeeInr: s.codFeeInr ? fromPaise(toPaise(s.codFeeInr)) : null,
    customerPriceInr: fromPaise(toPaise(s.customerPriceInr)),
    gstInr: fromPaise(toPaise(s.gstInr)),
    passThroughEdd: s.passThroughEdd,
    routingCode: s.routingCode,
    canonicalStatus: s.canonicalStatus,
    labelUrl: s.labelUrl ? `/api/v1/shipments/${s.id}/label` : null,
    parentShipmentId: s.parentShipmentId ?? null,
    isExternalReturn: s.isExternalReturn,
    externalLabelRef: s.externalLabelRef ?? null,
    bookingChannel: s.bookingChannel,
    bookedByStaffName: s.bookedByStaff?.name ?? null,
    counterPaymentMode: s.counterPaymentMode ?? null,
    counterPaymentRef: s.counterPaymentRef ?? null,
    hubBinLocation: s.hubBinLocation ?? null,
    pieceCount: s.pieceCount,
    isFragile: s.isFragile,
    isCritical: s.isCritical,
    isOdaPincode: s.isOdaPincode,
    deliveryVerificationMode: s.deliveryVerificationMode,
    specialHandlingNotes: s.specialHandlingNotes ?? null,
    tamperEvidentSealNo: s.tamperEvidentSealNo ?? null,
    insuranceOpted: s.insuranceOpted,
    insuredValueInr: fromPaise(toPaise(s.insuredValueInr)),
    insuranceFeeInr: fromPaise(toPaise(s.insuranceFeeInr)),
    fuelSurchargeInr: fromPaise(toPaise(s.fuelSurchargeInr)),
    docketFeeInr: fromPaise(toPaise(s.docketFeeInr)),
    odaFeeInr: fromPaise(toPaise(s.odaFeeInr)),
    oversizeFeeInr: fromPaise(toPaise(s.oversizeFeeInr)),
    handlingSecurityFeeInr: fromPaise(toPaise(s.handlingSecurityFeeInr)),
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    trackingEvents: s.trackingEvents?.map(serializeTrackingEvent),
  };
}

export function generateOrderNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = randomBytes(4).toString('hex').toUpperCase();
  return `MCA-${datePart}-${randPart}`;
}

export interface ShipmentServiceDeps {
  registry?: CarrierRegistry;
  storage?: IStorageAdapter;
  bookingChannel?: BookingChannel;
}

/**
 * Books a shipment idempotently: enforces COD KYC & e-Way Bill rules, computes
 * authoritative server-side pricing, runs ACID wallet/payment transactions, calls the
 * carrier adapter (with atomic reversal + CANCELLED state on failure), and stores a 4x6 PDF label.
 */
export async function createShipmentBooking(
  actor: { userId: string; role: UserRole },
  rawIdempotencyKey: string,
  rawPayload: z.input<typeof createShipmentSchema>,
  deps: ShipmentServiceDeps = {},
): Promise<CreateShipmentResponseDto> {
  const payload = createShipmentSchema.parse(rawPayload);
  const idempotencyKey = rawIdempotencyKey.trim();
  if (!idempotencyKey) {
    throw new ShipmentError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required');
  }

  // 1. Replay check before pricing or external carrier calls
  const existingReplay = await prisma.shipment.findUnique({
    where: { userId_idempotencyKey: { userId: actor.userId, idempotencyKey } },
    include: { carrier: { select: { code: true, name: true } } },
  });

  if (existingReplay) {
    const requestedCode = payload.carrierCode.trim().toUpperCase();
    if (
      existingReplay.carrier.code !== requestedCode ||
      existingReplay.serviceType !== payload.serviceType ||
      existingReplay.paymentMode !== payload.paymentMode ||
      existingReplay.fulfillmentMode !== payload.fulfillmentMode ||
      toPaise(existingReplay.declaredValue) !== toPaise(payload.declaredValueInr)
    ) {
      throw new ShipmentError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key already used for a different shipment payload',
      );
    }

    const wallet = await getWalletSummary(actor.userId);
    return {
      shipment: serializeShipment(existingReplay),
      wallet,
      idempotentReplay: true,
    };
  }

  // 2. Load fresh user & KYC status from DB and enforce COD / e-Way Bill compliance
  const dbUser = await prisma.user.findUnique({
    where: { id: actor.userId },
    select: { id: true, role: true, kycStatus: true, isActive: true },
  });
  if (!dbUser || !dbUser.isActive) {
    throw new ShipmentError(401, 'USER_INACTIVE', 'User account is inactive or missing');
  }

  if (payload.paymentMode === 'COD') {
    const codAllowed =
      dbUser.role === 'SUPER_ADMIN' ||
      (dbUser.role === 'VENDOR' && dbUser.kycStatus === 'APPROVED');
    if (!codAllowed) {
      throw new ShipmentError(
        403,
        'COD_NOT_ALLOWED',
        'COD shipments require an approved Vendor KYC account',
      );
    }
  }

  if (payload.declaredValueInr > env.ewayBillThresholdInr) {
    if (!payload.ewayBillNo || !EWAY_BILL_REGEX.test(payload.ewayBillNo)) {
      throw new ShipmentError(
        400,
        'EWAY_BILL_REQUIRED',
        `A valid 12-digit e-Way Bill number is required when declared value exceeds ₹${env.ewayBillThresholdInr}`,
      );
    }
  } else if (payload.ewayBillNo && !EWAY_BILL_REGEX.test(payload.ewayBillNo)) {
    throw new ShipmentError(
      400,
      'INVALID_EWAY_BILL',
      'e-Way Bill number must be a 12-digit numeric code',
    );
  }

  // 3. Recompute authoritative server-side pricing from live carrier_configs & rate engine
  let quoteLookup;
  try {
    quoteLookup = await getAuthoritativeQuoteForBooking({
      carrierCode: payload.carrierCode,
      serviceType: payload.serviceType,
      originPincode: payload.origin.pincode,
      destinationPincode: payload.destination.pincode,
      weightKg: payload.weightKg,
      dimensionsCm: payload.dimensionsCm,
      paymentMode: payload.paymentMode,
      declaredValueInr: payload.declaredValueInr,
      codAmountInr: payload.codAmountInr ?? 0,
      shipmentType: payload.shipmentType,
      userRole: dbUser.role,
      pieceCount: payload.pieceCount,
      isFragile: payload.isFragile,
      isCritical: payload.isCritical,
      isOdaPincode: payload.isOdaPincode,
      deliveryVerificationMode: payload.deliveryVerificationMode,
      insuranceOpted: payload.insuranceOpted,
      registry: deps.registry,
    });
  } catch (err) {
    if (err instanceof CarrierCapabilityRejectedError) {
      throw new ShipmentError(400, err.code, err.message, {
        missingCapabilities: err.missingCapabilities as CarrierCapabilityGapDto[],
      });
    }
    throw new ShipmentError(
      400,
      'CARRIER_UNAVAILABLE',
      err instanceof Error ? err.message : 'Selected carrier service is unavailable',
    );
  }

  const { carrier, adapter, quote, pricing } = quoteLookup;

  // Verify retail gateway stub signature against authoritative server-computed price
  if (payload.paymentConfirmation) {
    try {
      verifyPaymentSignature({
        gatewayOrderId: payload.paymentConfirmation.gatewayOrderId,
        gatewayPaymentId: payload.paymentConfirmation.gatewayPaymentId,
        gatewaySignature: payload.paymentConfirmation.gatewaySignature,
        amountInr: pricing.finalPriceInr,
      });
    } catch (err) {
      if (err instanceof PaymentGatewayError) {
        throw new ShipmentError(400, 'INVALID_PAYMENT_SIGNATURE', err.message);
      }
      throw err;
    }
  }

  // 4. Transaction 1: ACID wallet credit (if gateway stub) + debit + BOOKED shipment insert
  const orderNumber = generateOrderNumber();
  const tx1Outcome = await prisma.$transaction(async (tx) => {
    const concurrentExisting = await tx.shipment.findUnique({
      where: { userId_idempotencyKey: { userId: dbUser.id, idempotencyKey } },
      include: { carrier: { select: { code: true, name: true } } },
    });
    if (concurrentExisting) {
      return { replayed: true as const, shipment: concurrentExisting };
    }

    if (payload.paymentConfirmation) {
      await creditWallet({
        userId: dbUser.id,
        amountInr: pricing.finalPriceInr,
        category: 'PAYMENT_GATEWAY',
        idempotencyKey: `pg:${dbUser.id}:${idempotencyKey}`,
        referenceId: payload.paymentConfirmation.gatewayPaymentId,
        tx,
      });
    }

    await debitWallet({
      userId: dbUser.id,
      amountInr: pricing.finalPriceInr,
      category: 'SHIPMENT_BOOKING',
      idempotencyKey: `booking:${dbUser.id}:${idempotencyKey}`,
      referenceId: orderNumber,
      tx,
    });

    const created = await tx.shipment.create({
      data: {
        orderNumber,
        userId: dbUser.id,
        carrierId: carrier.id,
        direction: 'FORWARD',
        serviceType: payload.serviceType,
        fulfillmentMode: payload.fulfillmentMode,
        paymentMode: payload.paymentMode,
        codAmount: payload.paymentMode === 'COD' ? payload.codAmountInr!.toFixed(2) : null,
        declaredValue: payload.declaredValueInr.toFixed(2),
        ewayBillNo: payload.ewayBillNo ?? null,
        originJson: payload.origin as unknown as Prisma.InputJsonValue,
        destJson: payload.destination as unknown as Prisma.InputJsonValue,
        declaredWeightKg: payload.weightKg.toFixed(3),
        dimensionsJson: payload.dimensionsCm
          ? (payload.dimensionsCm as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        chargeableWeightKg: quote.chargeableWeightKg.toFixed(3),
        carrierCostInr: pricing.carrierCostInr.toFixed(2),
        codFeeInr: pricing.codFeeInr.toFixed(2),
        customerPriceInr: pricing.finalPriceInr.toFixed(2),
        gstInr: pricing.gstInr.toFixed(2),
        passThroughEdd: quote.passThroughEdd,
        canonicalStatus: 'BOOKED',
        idempotencyKey,
        bookingChannel: deps.bookingChannel ?? 'PORTAL',
        pieceCount: payload.pieceCount,
        isFragile: payload.isFragile,
        isCritical: payload.isCritical,
        isOdaPincode: payload.isOdaPincode,
        deliveryVerificationMode: payload.deliveryVerificationMode,
        specialHandlingNotes: payload.specialHandlingNotes ?? null,
        tamperEvidentSealNo: payload.tamperEvidentSealNo ?? null,
        insuranceOpted: payload.insuranceOpted,
        insuredValueInr: pricing.insuredValueInr.toFixed(2),
        insuranceFeeInr: pricing.insuranceFeeInr.toFixed(2),
        fuelSurchargeInr: pricing.fuelSurchargeInr.toFixed(2),
        docketFeeInr: pricing.docketFeeInr.toFixed(2),
        odaFeeInr: pricing.odaFeeInr.toFixed(2),
        oversizeFeeInr: pricing.oversizeFeeInr.toFixed(2),
        handlingSecurityFeeInr: pricing.handlingSecurityFeeInr.toFixed(2),
      },
      include: { carrier: { select: { code: true, name: true } } },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: created.id,
        canonicalStatus: 'BOOKED',
        rawCarrierStatus: 'ORDER_CREATED',
        location: payload.origin.city,
        remarks: 'Shipment booked via MCA portal',
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    return { replayed: false as const, shipment: created };
  });

  if (tx1Outcome.replayed) {
    const wallet = await getWalletSummary(dbUser.id);
    return {
      shipment: serializeShipment(tx1Outcome.shipment),
      wallet,
      idempotentReplay: true,
    };
  }

  const bookedShipment = tx1Outcome.shipment;

  // 5. Call carrier adapter outside Transaction 1; compensate atomically on failure
  let creation;
  try {
    if (!adapter) {
      throw new Error(`No carrier adapter available for ${carrier.code}`);
    }
    creation = await adapter.createShipment({
      orderNumber: bookedShipment.orderNumber,
      fulfillmentMode: payload.fulfillmentMode,
      paymentMode: payload.paymentMode,
      codAmountInr: payload.codAmountInr,
      declaredValueInr: payload.declaredValueInr,
      ewayBillNo: payload.ewayBillNo,
      weightKg: quote.chargeableWeightKg,
      dimensionsCm: payload.dimensionsCm,
      serviceType: payload.serviceType,
      origin: payload.origin,
      destination: payload.destination,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Carrier shipment creation failed';

    // Atomic compensation: mark CANCELLED + reverse wallet debit inside ONE transaction
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${bookedShipment.id}::uuid FOR UPDATE`;

      await tx.shipment.update({
        where: { id: bookedShipment.id },
        data: { canonicalStatus: 'CANCELLED' },
      });

      await tx.trackingEvent.create({
        data: {
          shipmentId: bookedShipment.id,
          canonicalStatus: 'CANCELLED',
          rawCarrierStatus: 'CARRIER_BOOKING_FAILED',
          location: 'Kota Hub, RJ',
          remarks: `Carrier booking failed (${errMsg}); payment reversed to wallet`,
          eventTimestamp: new Date(),
          source: 'HUB_SCAN',
        },
      });

      await creditWallet({
        userId: dbUser.id,
        amountInr: pricing.finalPriceInr,
        category: 'BOOKING_REVERSAL',
        idempotencyKey: `reversal:${bookedShipment.id}`,
        referenceId: bookedShipment.id,
        tx,
      });
    });

    throw new ShipmentError(
      502,
      'CARRIER_BOOKING_FAILED',
      `Carrier booking failed and funds were reversed to wallet: ${errMsg}`,
    );
  }

  // 6. Generate 4x6 thermal PDF label and finalize LABEL_GENERATED
  const storage = deps.storage ?? createStorageAdapter();
  const { storageKey } = await generateAndStoreShippingLabel(
    {
      orderNumber: bookedShipment.orderNumber,
      awbNumber: creation.awbNumber,
      carrierName: carrier.name,
      carrierCode: carrier.code,
      serviceType: payload.serviceType,
      fulfillmentMode: payload.fulfillmentMode,
      paymentMode: payload.paymentMode,
      codAmountInr: payload.paymentMode === 'COD' ? payload.codAmountInr!.toFixed(2) : null,
      declaredValueInr: payload.declaredValueInr.toFixed(2),
      ewayBillNo: payload.ewayBillNo ?? null,
      declaredWeightKg: payload.weightKg.toFixed(3),
      chargeableWeightKg: quote.chargeableWeightKg.toFixed(3),
      routingCode: creation.routingCode ?? null,
      origin: payload.origin,
      destination: payload.destination,
      pieceCount: payload.pieceCount,
      isFragile: payload.isFragile,
      isCritical: payload.isCritical,
      isOdaPincode: payload.isOdaPincode,
      deliveryVerificationMode: payload.deliveryVerificationMode,
      specialHandlingNotes: payload.specialHandlingNotes ?? null,
      tamperEvidentSealNo: payload.tamperEvidentSealNo ?? null,
      insuranceOpted: payload.insuranceOpted,
    },
    storage,
  );

  const finalized = await prisma.$transaction(async (tx) => {
    const updated = await tx.shipment.update({
      where: { id: bookedShipment.id },
      data: {
        awbNumber: creation.awbNumber,
        routingCode: creation.routingCode ?? null,
        labelUrl: storageKey,
        passThroughEdd: creation.passThroughEdd ?? quote.passThroughEdd,
        canonicalStatus: 'LABEL_GENERATED',
      },
      include: { carrier: { select: { code: true, name: true } } },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: bookedShipment.id,
        canonicalStatus: 'LABEL_GENERATED',
        rawCarrierStatus: 'LABEL_GENERATED',
        location: payload.fulfillmentMode === 'HUB_DROP' ? 'Kota Hub, RJ' : payload.origin.city,
        remarks: `AWB ${creation.awbNumber} & 4x6 label generated`,
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    return updated;
  });

  // Best-effort auto-issue GST tax invoice on booking finalization (lazy fallback on download)
  try {
    await ensureInvoiceForShipment(finalized.id, storage);
  } catch (err) {
    console.warn(`Best-effort GST invoice issuance skipped for ${finalized.orderNumber}:`, err);
  }

  const wallet = await getWalletSummary(dbUser.id);
  return {
    shipment: serializeShipment(finalized),
    wallet,
    idempotentReplay: false,
  };
}

interface LockedShipmentRow {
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

/**
 * Cancels an eligible pre-pickup shipment (`BOOKED` | `LABEL_GENERATED`) under a
 * `SELECT ... FOR UPDATE` row lock, reverses any linked PartnerPaymentSplit atomically,
 * and refunds `customerPriceInr` back to the user's wallet when wallet-funded.
 */
export async function cancelShipmentBooking(
  actor: { userId: string; role: UserRole },
  shipmentId: string,
  deps: ShipmentServiceDeps = {},
): Promise<ShipmentCancelResponseDto> {
  const outcome = await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<LockedShipmentRow[]>`
      SELECT id, order_number, user_id, carrier_id, awb_number, customer_price_inr,
             canonical_status, booking_channel, external_order_id
      FROM shipments
      WHERE id = ${shipmentId}::uuid
      FOR UPDATE
    `;

    if (lockedRows.length === 0) {
      throw new ShipmentError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
    }

    const row = lockedRows[0];

    if (actor.role !== 'SUPER_ADMIN' && row.user_id !== actor.userId) {
      throw new ShipmentError(403, 'FORBIDDEN', 'You do not have permission to cancel this shipment');
    }

    if (row.canonical_status !== 'BOOKED' && row.canonical_status !== 'LABEL_GENERATED') {
      throw new ShipmentError(
        409,
        'CANCELLATION_NOT_ALLOWED',
        `Cannot cancel shipment in ${row.canonical_status} status`,
      );
    }

    const splitReversal = await reversePartnerSplitOnCancel(
      tx,
      { id: row.id, orderNumber: row.order_number },
      'Cancelled prior to pickup / hub inward',
      actor.userId,
    );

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
            throw new ShipmentError(502, 'CARRIER_CANCEL_FAILED', cancelRes.message);
          }
        }
      }
    }

    const updatedShipment = await tx.shipment.update({
      where: { id: row.id },
      data: { canonicalStatus: 'CANCELLED' },
      include: { carrier: { select: { code: true, name: true } } },
    });

    const shouldRefundWallet =
      !splitReversal.hasSplit || splitReversal.paymentFlow === 'VENDOR_WALLET';

    await tx.trackingEvent.create({
      data: {
        shipmentId: row.id,
        canonicalStatus: 'CANCELLED',
        rawCarrierStatus: 'SHIPMENT_CANCELLED',
        location: 'Kota Hub, RJ',
        remarks: shouldRefundWallet
          ? 'Shipment cancelled before pickup/hub inward; refunded to wallet'
          : splitReversal.paymentFlow === 'PREPAID_SPLIT'
            ? `Shipment cancelled before hub inward; PG split refund initiated (${splitReversal.pgRefundRef ?? 'stub'})`
            : 'COD Split shipment cancelled before hub inward',
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    const refundPaise = shouldRefundWallet ? toPaise(row.customer_price_inr) : 0;
    let walletDto;
    if (shouldRefundWallet && refundPaise > 0) {
      const refundRes = await creditWallet({
        userId: row.user_id,
        amountInr: refundPaise / 100,
        category: 'CANCELLATION_REFUND',
        idempotencyKey: `cancel:${row.id}`,
        referenceId: row.id,
        tx,
      });
      walletDto = refundRes.wallet;
    } else {
      const walletRow = await tx.wallet.findUniqueOrThrow({ where: { userId: row.user_id } });
      walletDto = serializeWallet(walletRow);
    }

    return {
      result: {
        shipment: serializeShipment(updatedShipment),
        refundedInr: fromPaise(refundPaise),
        wallet: walletDto,
      },
      webhookMeta:
        row.booking_channel === 'PARTNER_API'
          ? {
              vendorUserId: row.user_id,
              shipmentId: row.id,
              externalOrderId: row.external_order_id,
              orderNumber: row.order_number,
              awbNumber: row.awb_number,
              pgRefundRef: splitReversal.pgRefundRef,
            }
          : null,
      cacheIds: [row.order_number, row.awb_number],
    };
  });

  await invalidateTrackingCache(outcome.cacheIds);

  if (outcome.webhookMeta) {
    await emitPartnerWebhookBestEffort({
      vendorUserId: outcome.webhookMeta.vendorUserId,
      eventType: 'shipment.cancelled',
      data: {
        shipmentId: outcome.webhookMeta.shipmentId,
        externalOrderId: outcome.webhookMeta.externalOrderId,
        orderNumber: outcome.webhookMeta.orderNumber,
        awbNumber: outcome.webhookMeta.awbNumber,
        canonicalStatus: 'CANCELLED',
        ...(outcome.webhookMeta.pgRefundRef
          ? { pgRefundRef: outcome.webhookMeta.pgRefundRef }
          : {}),
      },
    });
  }

  return outcome.result;
}

export async function listShipmentsForActor(
  actor: { userId: string; role: UserRole },
  query: { page: number; limit: number; status?: CanonicalStatus },
): Promise<ShipmentListResponseDto> {
  const isStaff = actor.role === 'SUPER_ADMIN' || actor.role === 'HUB_OPERATOR';
  const where: Prisma.ShipmentWhereInput = {
    ...(isStaff ? {} : { userId: actor.userId }),
    ...(query.status ? { canonicalStatus: query.status } : {}),
  };

  const skip = (query.page - 1) * query.limit;
  const [total, shipments] = await Promise.all([
    prisma.shipment.count({ where }),
    prisma.shipment.findMany({
      where,
      include: { carrier: { select: { code: true, name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: query.limit,
    }),
  ]);

  return {
    shipments: shipments.map(serializeShipment),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

export async function getShipmentDetailForActor(
  actor: { userId: string; role: UserRole },
  shipmentId: string,
): Promise<ShipmentDto> {
  const shipment = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    include: {
      carrier: { select: { code: true, name: true } },
      trackingEvents: { orderBy: [{ eventTimestamp: 'asc' }, { id: 'asc' }] },
    },
  });

  if (!shipment) {
    throw new ShipmentError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
  }

  const isStaff = actor.role === 'SUPER_ADMIN' || actor.role === 'HUB_OPERATOR';
  if (!isStaff && shipment.userId !== actor.userId) {
    throw new ShipmentError(403, 'FORBIDDEN', 'You do not have permission to view this shipment');
  }

  return serializeShipment(shipment);
}

export async function getShipmentLabelPdfForActor(
  actor: { userId: string; role: UserRole },
  shipmentId: string,
  storage: IStorageAdapter = createStorageAdapter(),
): Promise<{ filename: string; pdfBuffer: Buffer }> {
  const shipment = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    select: {
      id: true,
      userId: true,
      awbNumber: true,
      orderNumber: true,
      labelUrl: true,
      canonicalStatus: true,
      bookingChannel: true,
    },
  });

  if (!shipment) {
    throw new ShipmentError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
  }

  const canAccess =
    actor.role === 'SUPER_ADMIN' ||
    actor.role === 'HUB_OPERATOR' ||
    shipment.userId === actor.userId;
  if (!canAccess) {
    throw new ShipmentError(403, 'FORBIDDEN', 'You do not have permission to access this label');
  }

  if (shipment.canonicalStatus === 'CANCELLED') {
    throw new ShipmentError(
      409,
      'SHIPMENT_CANCELLED',
      'Cannot access or print label for a cancelled shipment',
    );
  }

  if (!shipment.labelUrl) {
    throw new ShipmentError(404, 'LABEL_NOT_FOUND', 'Shipping label is not available for this shipment');
  }

  const pdfBuffer = await storage.getObject(shipment.labelUrl);
  const filename = `${shipment.awbNumber ?? shipment.orderNumber}.pdf`;
  return { filename, pdfBuffer };
}

export { WalletError };
