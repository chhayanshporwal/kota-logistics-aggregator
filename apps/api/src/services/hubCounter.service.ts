import bcrypt from 'bcryptjs';
import { Prisma, type BookingChannel, type CanonicalStatus, type CounterPaymentMode, type UserRole } from '@prisma/client';
import {
  ADMIN_SHIPMENT_WINDOWS,
  COUNTER_PAYMENT_MODES,
  DELIVERY_VERIFICATION_MODES,
  SERVICE_TYPES,
  SHIPMENT_TYPES,
  type AddressInfo,
  type DimensionsCm,
  type HubCounterBookingsResponseDto,
  type ShipmentDto,
  type WalkInCounterBookingResponseDto,
} from '@mca/shared';
import { z } from 'zod';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { WALKIN_COUNTER_ACCOUNT } from '../db/seedData';
import { createStorageAdapter, type IStorageAdapter } from '../storage/storage.adapter';
import { getWindowStartDate } from './analytics.service';
import { HubError } from './hub.service';
import { ensureInvoiceForShipment, serializeGstInvoice } from './invoice.service';
import { generateAndStoreShippingLabel } from './label.service';
import {
  evaluateCarrierCapabilities,
  quoteCarrierServiceForShipment,
  resolveCarrierAdapter,
  type CarrierWithConfigAndCards,
} from './rateComparison.service';
import {
  EWAY_BILL_REGEX,
  generateOrderNumber,
  PHONE_REGEX,
  PINCODE_REGEX,
  serializeShipment,
} from './shipment.service';
import { invalidateTrackingCache } from './tracking.service';
import { creditWallet, debitWallet, fromPaise, toPaise } from './wallet.service';

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

function normalizeAddressObject(raw: unknown, defaultPincode?: string): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const obj = raw as Record<string, unknown>;
  const line1 =
    typeof obj.line1 === 'string' && obj.line1.trim() !== ''
      ? obj.line1
      : typeof obj.addressLine1 === 'string'
        ? obj.addressLine1
        : obj.line1;
  const pincode =
    typeof obj.pincode === 'string' && obj.pincode.trim() !== ''
      ? obj.pincode
      : (defaultPincode ?? obj.pincode);
  return {
    ...obj,
    line1,
    pincode,
  };
}

const counterAddressBaseSchema = z.object({
  name: z.string().trim().min(2, 'Contact name is required').max(100),
  phone: z.string().trim().regex(PHONE_REGEX, 'Phone must be a valid 10-digit Indian mobile number'),
  line1: z.string().trim().min(3, 'Address line 1 is required').max(200),
  line2: z.preprocess(emptyToUndefined, z.string().trim().max(200).optional()),
  city: z.string().trim().min(2, 'City is required').max(100),
  state: z.string().trim().min(2, 'State is required').max(100),
  pincode: z.string().trim().regex(PINCODE_REGEX, 'Pincode must be a 6-digit Indian pincode'),
});

const senderAddressSchema = z.preprocess(
  (v) => normalizeAddressObject(v, '324005'),
  counterAddressBaseSchema,
);

const receiverAddressSchema = z.preprocess(
  (v) => normalizeAddressObject(v),
  counterAddressBaseSchema,
);

const counterShipmentTypeSchema = z.preprocess((v) => {
  if (typeof v === 'string' && v.trim().toUpperCase() === 'B2B_CARGO') {
    return 'B2B_FREIGHT';
  }
  return v;
}, z.enum(SHIPMENT_TYPES));

export const hubCounterBookingSchema = z
  .object({
    carrierId: z.string().uuid('Valid carrierId is required'),
    serviceType: z.enum(SERVICE_TYPES),
    shipmentType: counterShipmentTypeSchema,
    actualWeightKg: z.coerce
      .number()
      .finite()
      .positive('Actual weight must be greater than 0')
      .max(50000),
    lengthCm: z.coerce.number().finite().positive().max(1000).optional(),
    widthCm: z.coerce.number().finite().positive().max(1000).optional(),
    heightCm: z.coerce.number().finite().positive().max(1000).optional(),
    declaredValueInr: z.coerce
      .number()
      .finite()
      .positive('Declared value must be greater than 0')
      .max(100_000_000),
    ewayBillNumber: z.preprocess(emptyToUndefined, z.string().trim().optional()),
    sender: senderAddressSchema,
    receiver: receiverAddressSchema,
    counterPaymentMode: z.enum(COUNTER_PAYMENT_MODES),
    counterPaymentRef: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
    pieceCount: z.coerce.number().int().min(1).max(500).default(1),
    isFragile: z.boolean().default(false),
    isCritical: z.boolean().default(false),
    isOdaPincode: z.boolean().default(false),
    deliveryVerificationMode: z.enum(DELIVERY_VERIFICATION_MODES).default('STANDARD'),
    specialHandlingNotes: z.preprocess(emptyToUndefined, z.string().trim().max(300).optional()),
    tamperEvidentSealNo: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
    insuranceOpted: z.boolean().default(false),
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
  )
  .refine(
    (d) =>
      d.counterPaymentMode === 'CASH' ||
      Boolean(d.counterPaymentRef && d.counterPaymentRef.trim().length > 0),
    {
      message: 'Payment reference / transaction ID is required for UPI or CARD counter payments',
      path: ['counterPaymentRef'],
    },
  );

export type ValidatedHubCounterBookingInput = z.infer<typeof hubCounterBookingSchema>;

export const hubCounterBookingsQuerySchema = z.object({
  window: z.preprocess(emptyToUndefined, z.enum(ADMIN_SHIPMENT_WINDOWS).default('today')),
  paymentMode: z.preprocess(emptyToUndefined, z.enum(COUNTER_PAYMENT_MODES).optional()),
  status: z.preprocess(emptyToUndefined, z.enum(['ALL', 'ACTIVE', 'CANCELLED']).default('ALL')),
  search: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const cancelCounterBookingSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Cancellation reason must be at least 3 characters')
    .max(300),
});

export interface HubCounterServiceDeps {
  registry?: CarrierRegistry;
  storage?: IStorageAdapter;
}

/** Resolves or creates the dedicated walkin@mca-kota.in system Retail account and ₹0.00 wallet. */
export async function resolveWalkInCounterUser(): Promise<{ id: string }> {
  const existing = await prisma.user.findUnique({
    where: { email: WALKIN_COUNTER_ACCOUNT.email },
    select: { id: true },
  });
  if (existing) {
    await prisma.wallet.upsert({
      where: { userId: existing.id },
      create: {
        userId: existing.id,
        balanceInr: '0.00',
        holdAmountInr: '0.00',
        creditLimitInr: '0.00',
      },
      update: {},
    });
    return existing;
  }

  const passwordHash = await bcrypt.hash(`WALKIN-${env.encryptionKey.slice(0, 16)}`, 6);
  const created = await prisma.user.upsert({
    where: { email: WALKIN_COUNTER_ACCOUNT.email },
    create: {
      role: WALKIN_COUNTER_ACCOUNT.role,
      name: WALKIN_COUNTER_ACCOUNT.name,
      email: WALKIN_COUNTER_ACCOUNT.email,
      phone: WALKIN_COUNTER_ACCOUNT.phone,
      passwordHash,
      kycStatus: WALKIN_COUNTER_ACCOUNT.kycStatus,
      isActive: true,
    },
    update: {},
    select: { id: true },
  });

  await prisma.wallet.upsert({
    where: { userId: created.id },
    create: {
      userId: created.id,
      balanceInr: '0.00',
      holdAmountInr: '0.00',
      creditLimitInr: '0.00',
    },
    update: {},
  });

  return created;
}

export async function createHubCounterBooking(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  rawIdempotencyKey: string,
  rawPayload: z.input<typeof hubCounterBookingSchema>,
  deps: HubCounterServiceDeps = {},
): Promise<WalkInCounterBookingResponseDto> {
  const payload = hubCounterBookingSchema.parse(rawPayload);
  const idempotencyKey = rawIdempotencyKey.trim();
  if (!idempotencyKey) {
    throw new HubError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required');
  }

  if (payload.declaredValueInr > env.ewayBillThresholdInr) {
    if (!payload.ewayBillNumber || !EWAY_BILL_REGEX.test(payload.ewayBillNumber)) {
      throw new HubError(
        400,
        'EWAY_BILL_REQUIRED',
        `A valid 12-digit e-Way Bill number is required when declared value exceeds ₹${env.ewayBillThresholdInr}`,
      );
    }
  } else if (payload.ewayBillNumber && !EWAY_BILL_REGEX.test(payload.ewayBillNumber)) {
    throw new HubError(
      400,
      'INVALID_EWAY_BILL',
      'e-Way Bill number must be a 12-digit numeric code',
    );
  }

  const walkInUser = await resolveWalkInCounterUser();

  const existingReplay = await prisma.shipment.findUnique({
    where: { userId_idempotencyKey: { userId: walkInUser.id, idempotencyKey } },
    include: {
      carrier: { select: { code: true, name: true } },
      bookedByStaff: { select: { name: true } },
      gstInvoice: { include: { shipment: { select: { orderNumber: true, awbNumber: true } } } },
    },
  });

  if (existingReplay) {
    if (
      existingReplay.carrierId !== payload.carrierId ||
      existingReplay.serviceType !== payload.serviceType ||
      toPaise(existingReplay.declaredValue) !== toPaise(payload.declaredValueInr) ||
      existingReplay.counterPaymentMode !== payload.counterPaymentMode
    ) {
      throw new HubError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key already used for a different counter booking payload',
      );
    }
    return {
      shipment: serializeShipment(existingReplay),
      invoice: existingReplay.gstInvoice ? serializeGstInvoice(existingReplay.gstInvoice) : null,
      idempotentReplay: true,
    };
  }

  const carrier = await prisma.carrier.findUnique({
    where: { id: payload.carrierId },
    include: { config: true, rateCards: true },
  });
  if (!carrier || !carrier.isActive || !carrier.config) {
    throw new HubError(400, 'CARRIER_UNAVAILABLE', 'Selected carrier is not active or configured');
  }

  const dimensionsCm: DimensionsCm | undefined =
    payload.lengthCm !== undefined && payload.widthCm !== undefined && payload.heightCm !== undefined
      ? { length: payload.lengthCm, width: payload.widthCm, height: payload.heightCm }
      : undefined;

  const missingCaps = evaluateCarrierCapabilities(carrier.config, {
    weightKg: payload.actualWeightKg,
    lengthCm: dimensionsCm?.length,
    widthCm: dimensionsCm?.width,
    heightCm: dimensionsCm?.height,
    declaredValueInr: payload.declaredValueInr,
    pieceCount: payload.pieceCount,
    isFragile: payload.isFragile,
    isCritical: payload.isCritical,
    isOdaPincode: payload.isOdaPincode,
    deliveryVerificationMode: payload.deliveryVerificationMode,
    insuranceOpted: payload.insuranceOpted,
  });
  if (missingCaps.length > 0) {
    throw new HubError(
      400,
      'CARRIER_CAPABILITY_UNSUPPORTED',
      `${carrier.code} does not support selected shipment requirements: ${missingCaps
        .map((c) => c.label)
        .join(', ')}`,
      { missingCapabilities: missingCaps },
    );
  }

  let quoteResult;
  try {
    quoteResult = await quoteCarrierServiceForShipment({
      carrier: carrier as CarrierWithConfigAndCards,
      serviceType: payload.serviceType,
      originPincode: payload.sender.pincode,
      destinationPincode: payload.receiver.pincode,
      weightKg: payload.actualWeightKg,
      dimensionsCm,
      paymentMode: 'PREPAID',
      declaredValueInr: payload.declaredValueInr,
      codAmountInr: 0,
      shipmentType: payload.shipmentType,
      userRole: 'RETAIL_CUSTOMER',
      isFragile: payload.isFragile,
      isCritical: payload.isCritical,
      isOdaPincode: payload.isOdaPincode,
      deliveryVerificationMode: payload.deliveryVerificationMode,
      insuranceOpted: payload.insuranceOpted,
      registry: deps.registry,
    });
  } catch (err) {
    throw new HubError(
      400,
      'CARRIER_UNAVAILABLE',
      err instanceof Error ? err.message : 'Selected carrier service is unavailable',
    );
  }

  const { quote, pricing } = quoteResult;
  const adapter = resolveCarrierAdapter(carrier as CarrierWithConfigAndCards, deps.registry);
  const orderNumber = generateOrderNumber();

  // Transaction 1: balanced walk-in ledger (+COUNTER_COLLECTION, -SHIPMENT_BOOKING) + BOOKED shipment
  const tx1Outcome = await prisma.$transaction(async (tx) => {
    const concurrentExisting = await tx.shipment.findUnique({
      where: { userId_idempotencyKey: { userId: walkInUser.id, idempotencyKey } },
      include: {
        carrier: { select: { code: true, name: true } },
        bookedByStaff: { select: { name: true } },
        gstInvoice: { include: { shipment: { select: { orderNumber: true, awbNumber: true } } } },
      },
    });
    if (concurrentExisting) {
      return { replayed: true as const, shipment: concurrentExisting };
    }

    await tx.$queryRaw`SELECT id FROM wallets WHERE user_id = ${walkInUser.id}::uuid FOR UPDATE`;

    await creditWallet({
      userId: walkInUser.id,
      amountInr: pricing.finalPriceInr,
      category: 'COUNTER_COLLECTION',
      idempotencyKey: `counter-in:${idempotencyKey}`,
      referenceId: orderNumber,
      tx,
    });

    await debitWallet({
      userId: walkInUser.id,
      amountInr: pricing.finalPriceInr,
      category: 'SHIPMENT_BOOKING',
      idempotencyKey: `booking:${walkInUser.id}:${idempotencyKey}`,
      referenceId: orderNumber,
      tx,
    });

    const created = await tx.shipment.create({
      data: {
        orderNumber,
        userId: walkInUser.id,
        carrierId: carrier.id,
        direction: 'FORWARD',
        serviceType: payload.serviceType,
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        codAmount: null,
        declaredValue: payload.declaredValueInr.toFixed(2),
        ewayBillNo: payload.ewayBillNumber ?? null,
        originJson: payload.sender as unknown as Prisma.InputJsonValue,
        destJson: payload.receiver as unknown as Prisma.InputJsonValue,
        declaredWeightKg: payload.actualWeightKg.toFixed(3),
        dimensionsJson: dimensionsCm
          ? (dimensionsCm as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        chargeableWeightKg: quote.chargeableWeightKg.toFixed(3),
        actualHubWeightKg: payload.actualWeightKg.toFixed(3),
        carrierCostInr: pricing.carrierCostInr.toFixed(2),
        codFeeInr: pricing.codFeeInr.toFixed(2),
        customerPriceInr: pricing.finalPriceInr.toFixed(2),
        gstInr: pricing.gstInr.toFixed(2),
        passThroughEdd: quote.passThroughEdd,
        canonicalStatus: 'BOOKED',
        idempotencyKey,
        bookingChannel: 'HUB_COUNTER',
        bookedByStaffId: actor.userId,
        counterPaymentMode: payload.counterPaymentMode,
        counterPaymentRef: payload.counterPaymentRef ?? null,
        hubBinLocation: `BAY-${carrier.code}`,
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
      include: {
        carrier: { select: { code: true, name: true } },
        bookedByStaff: { select: { name: true } },
      },
    });

    return { replayed: false as const, shipment: created };
  });

  if (tx1Outcome.replayed) {
    return {
      shipment: serializeShipment(tx1Outcome.shipment),
      invoice: tx1Outcome.shipment.gstInvoice
        ? serializeGstInvoice(tx1Outcome.shipment.gstInvoice)
        : null,
      idempotentReplay: true,
    };
  }

  const bookedShipment = tx1Outcome.shipment;

  // Call carrier adapter outside Transaction 1; atomically compensate on failure
  let creation;
  try {
    if (!adapter) {
      throw new Error(`No carrier adapter available for ${carrier.code}`);
    }
    creation = await adapter.createShipment({
      orderNumber: bookedShipment.orderNumber,
      fulfillmentMode: 'HUB_DROP',
      paymentMode: 'PREPAID',
      declaredValueInr: payload.declaredValueInr,
      ewayBillNo: payload.ewayBillNumber,
      weightKg: quote.chargeableWeightKg,
      dimensionsCm,
      serviceType: payload.serviceType,
      origin: payload.sender as AddressInfo,
      destination: payload.receiver as AddressInfo,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Carrier shipment creation failed';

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
          remarks: 'Carrier booking failed; counter shipment cancelled',
          eventTimestamp: new Date(),
          source: 'HUB_SCAN',
        },
      });

      await creditWallet({
        userId: walkInUser.id,
        amountInr: pricing.finalPriceInr,
        category: 'BOOKING_REVERSAL',
        idempotencyKey: `reversal:${bookedShipment.id}`,
        referenceId: bookedShipment.id,
        tx,
      });

      await debitWallet({
        userId: walkInUser.id,
        amountInr: pricing.finalPriceInr,
        category: 'COUNTER_REFUND',
        idempotencyKey: `counter-out:${bookedShipment.id}`,
        referenceId: bookedShipment.id,
        tx,
      });

      await tx.auditLog.create({
        data: {
          actorId: actor.userId,
          entityType: 'SHIPMENT',
          entityId: bookedShipment.id,
          action: 'HUB_COUNTER_BOOKING_FAILED',
          newValueJson: {
            orderNumber: bookedShipment.orderNumber,
            counterPaymentMode: payload.counterPaymentMode,
            reason: errMsg,
          },
          ipAddress: actor.ipAddress ?? null,
        },
      });
    });

    throw new HubError(
      502,
      'CARRIER_BOOKING_FAILED',
      `Carrier booking failed and counter collection was reversed: ${errMsg}`,
    );
  }

  // Generate 4x6 thermal PDF label
  const storage = deps.storage ?? createStorageAdapter();
  const { storageKey } = await generateAndStoreShippingLabel(
    {
      orderNumber: bookedShipment.orderNumber,
      awbNumber: creation.awbNumber,
      carrierName: carrier.name,
      carrierCode: carrier.code,
      serviceType: payload.serviceType,
      fulfillmentMode: 'HUB_DROP',
      paymentMode: 'PREPAID',
      codAmountInr: null,
      declaredValueInr: payload.declaredValueInr.toFixed(2),
      ewayBillNo: payload.ewayBillNumber ?? null,
      declaredWeightKg: payload.actualWeightKg.toFixed(3),
      chargeableWeightKg: quote.chargeableWeightKg.toFixed(3),
      routingCode: creation.routingCode ?? null,
      origin: payload.sender as AddressInfo,
      destination: payload.receiver as AddressInfo,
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

  // Finalize directly into RECEIVED_AT_HUB with operational events only (zero financial remarks)
  const t0 = new Date();
  const t1 = new Date(t0.getTime() + 10);
  const t2 = new Date(t0.getTime() + 20);

  const finalized = await prisma.$transaction(async (tx) => {
    const updated = await tx.shipment.update({
      where: { id: bookedShipment.id },
      data: {
        awbNumber: creation.awbNumber,
        routingCode: creation.routingCode ?? null,
        labelUrl: storageKey,
        passThroughEdd: creation.passThroughEdd ?? quote.passThroughEdd,
        canonicalStatus: 'RECEIVED_AT_HUB',
        lastTrackedAt: t2,
      },
      include: {
        carrier: { select: { code: true, name: true } },
        bookedByStaff: { select: { name: true } },
      },
    });

    await tx.trackingEvent.createMany({
      data: [
        {
          shipmentId: bookedShipment.id,
          canonicalStatus: 'BOOKED',
          rawCarrierStatus: 'ORDER_CREATED',
          location: 'Kota Hub, RJ',
          remarks: 'Shipment booked at Kota Hub counter',
          eventTimestamp: t0,
          source: 'HUB_SCAN',
        },
        {
          shipmentId: bookedShipment.id,
          canonicalStatus: 'LABEL_GENERATED',
          rawCarrierStatus: 'LABEL_GENERATED',
          location: 'Kota Hub, RJ',
          remarks: `AWB ${creation.awbNumber} & 4x6 label generated`,
          eventTimestamp: t1,
          source: 'HUB_SCAN',
        },
        {
          shipmentId: bookedShipment.id,
          canonicalStatus: 'RECEIVED_AT_HUB',
          rawCarrierStatus: 'HUB_INWARD_SCANNED',
          location: 'Kota Hub, RJ',
          remarks: `Parcel weighed (${payload.actualWeightKg.toFixed(3)} kg) & checked in at Kota Hub`,
          eventTimestamp: t2,
          source: 'HUB_SCAN',
        },
      ],
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'SHIPMENT',
        entityId: bookedShipment.id,
        action: 'HUB_COUNTER_BOOKING',
        newValueJson: {
          orderNumber: bookedShipment.orderNumber,
          awbNumber: creation.awbNumber,
          carrierCode: carrier.code,
          counterPaymentMode: payload.counterPaymentMode,
          counterPaymentRef: payload.counterPaymentRef ?? null,
          amountCollectedInr: pricing.finalPriceInr.toFixed(2),
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    return updated;
  });

  // Generate SAC 996812 GST Tax Invoice PDF
  let invoiceDto = null;
  try {
    const inv = await ensureInvoiceForShipment(finalized.id, storage);
    invoiceDto = inv.invoice;
  } catch (err) {
    console.warn(`GST invoice issuance skipped for counter shipment ${finalized.orderNumber}:`, err);
  }

  await invalidateTrackingCache([finalized.orderNumber, finalized.awbNumber]);

  return {
    shipment: serializeShipment(finalized),
    invoice: invoiceDto,
    idempotentReplay: false,
  };
}

export async function listHubCounterBookings(
  query: z.infer<typeof hubCounterBookingsQuerySchema>,
): Promise<HubCounterBookingsResponseDto> {
  const baseWhere: Prisma.ShipmentWhereInput = {
    bookingChannel: 'HUB_COUNTER',
  };

  if (query.window !== 'all') {
    baseWhere.createdAt = { gte: getWindowStartDate(query.window) };
  }
  if (query.paymentMode) {
    baseWhere.counterPaymentMode = query.paymentMode;
  }
  const term = query.search?.trim();
  if (term) {
    baseWhere.OR = [
      { orderNumber: { contains: term, mode: 'insensitive' } },
      { awbNumber: { contains: term, mode: 'insensitive' } },
      { counterPaymentRef: { contains: term, mode: 'insensitive' } },
      { destJson: { path: ['pincode'], string_contains: term } },
      { originJson: { path: ['name'], string_contains: term } },
      { destJson: { path: ['name'], string_contains: term } },
    ];
  }

  const listWhere: Prisma.ShipmentWhereInput = {
    ...baseWhere,
    ...(query.status === 'ACTIVE'
      ? { canonicalStatus: { not: 'CANCELLED' } }
      : query.status === 'CANCELLED'
        ? { canonicalStatus: 'CANCELLED' }
        : {}),
  };

  const skip = (query.page - 1) * query.limit;

  const [total, rows, summaryRows] = await Promise.all([
    prisma.shipment.count({ where: listWhere }),
    prisma.shipment.findMany({
      where: listWhere,
      include: {
        carrier: { select: { code: true, name: true } },
        bookedByStaff: { select: { name: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: query.limit,
    }),
    prisma.shipment.findMany({
      where: baseWhere,
      select: {
        canonicalStatus: true,
        counterPaymentMode: true,
        customerPriceInr: true,
      },
    }),
  ]);

  let totalCollectedPaise = 0;
  let refundedTotalPaise = 0;
  let cashTotalPaise = 0;
  let upiTotalPaise = 0;
  let cardTotalPaise = 0;
  let activeCount = 0;
  let cancelledCount = 0;

  for (const r of summaryRows) {
    const amt = toPaise(r.customerPriceInr);
    if (r.canonicalStatus === 'CANCELLED') {
      cancelledCount += 1;
      refundedTotalPaise += amt;
      continue;
    }
    activeCount += 1;
    totalCollectedPaise += amt;
    if (r.counterPaymentMode === 'CASH') cashTotalPaise += amt;
    else if (r.counterPaymentMode === 'UPI') upiTotalPaise += amt;
    else if (r.counterPaymentMode === 'CARD') cardTotalPaise += amt;
  }

  return {
    bookings: rows.map(serializeShipment),
    summary: {
      window: query.window,
      totalCount: activeCount,
      cancelledCount,
      totalCollectedInr: fromPaise(totalCollectedPaise),
      refundedTotalInr: fromPaise(refundedTotalPaise),
      cashTotalInr: fromPaise(cashTotalPaise),
      upiTotalInr: fromPaise(upiTotalPaise),
      cardTotalInr: fromPaise(cardTotalPaise),
    },
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.limit)),
    },
  };
}

interface LockedCounterCancelRow {
  id: string;
  order_number: string;
  user_id: string;
  carrier_id: string;
  awb_number: string | null;
  customer_price_inr: Prisma.Decimal;
  canonical_status: CanonicalStatus;
  booking_channel: BookingChannel;
  counter_payment_mode: CounterPaymentMode | null;
}

const CANCELLABLE_COUNTER_STATUSES = new Set<CanonicalStatus>([
  'BOOKED',
  'LABEL_GENERATED',
  'RECEIVED_AT_HUB',
]);

export async function cancelHubCounterBooking(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  shipmentId: string,
  input: z.infer<typeof cancelCounterBookingSchema>,
  deps: { registry?: CarrierRegistry } = {},
): Promise<{ shipment: ShipmentDto; refundedInr: string }> {
  const result = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<LockedCounterCancelRow[]>`
      SELECT id, order_number, user_id, carrier_id, awb_number, customer_price_inr,
             canonical_status, booking_channel, counter_payment_mode
      FROM shipments
      WHERE id = ${shipmentId}::uuid
      FOR UPDATE
    `;

    if (locked.length === 0) {
      throw new HubError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
    }
    const row = locked[0];

    if (row.booking_channel !== 'HUB_COUNTER') {
      throw new HubError(
        400,
        'NOT_COUNTER_BOOKING',
        'Only walk-in HUB_COUNTER shipments can be cancelled from the Hub Counter console',
      );
    }

    if (row.canonical_status === 'CANCELLED') {
      throw new HubError(409, 'ALREADY_CANCELLED', 'This counter booking is already cancelled');
    }

    const manifested = await tx.manifestShipment.findFirst({
      where: { shipmentId: row.id },
      select: { id: true },
    });
    if (manifested) {
      throw new HubError(
        409,
        'ALREADY_MANIFESTED',
        'Cannot cancel a walk-in shipment already consolidated into a carrier manifest',
      );
    }

    if (!CANCELLABLE_COUNTER_STATUSES.has(row.canonical_status)) {
      throw new HubError(
        409,
        'CANCELLATION_NOT_ALLOWED',
        `Cannot cancel walk-in shipment in ${row.canonical_status} status`,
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
            throw new HubError(502, 'CARRIER_CANCEL_FAILED', cancelRes.message);
          }
        }
      }
    }

    const updated = await tx.shipment.update({
      where: { id: row.id },
      data: { canonicalStatus: 'CANCELLED' },
      include: {
        carrier: { select: { code: true, name: true } },
        bookedByStaff: { select: { name: true } },
      },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: row.id,
        canonicalStatus: 'CANCELLED',
        rawCarrierStatus: 'HUB_COUNTER_CANCELLED',
        location: 'Kota Hub, RJ',
        remarks: 'Cancelled at Kota Hub counter',
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    const refundPaise = toPaise(row.customer_price_inr);
    const refundInr = refundPaise / 100;

    await creditWallet({
      userId: row.user_id,
      amountInr: refundInr,
      category: 'BOOKING_REVERSAL',
      idempotencyKey: `counter-cancel-rev:${row.id}`,
      referenceId: row.id,
      tx,
    });

    await debitWallet({
      userId: row.user_id,
      amountInr: refundInr,
      category: 'COUNTER_REFUND',
      idempotencyKey: `counter-cancel-out:${row.id}`,
      referenceId: row.id,
      tx,
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'SHIPMENT',
        entityId: row.id,
        action: 'HUB_COUNTER_CANCEL',
        oldValueJson: { canonicalStatus: row.canonical_status },
        newValueJson: {
          canonicalStatus: 'CANCELLED',
          reason: input.reason,
          counterPaymentMode: row.counter_payment_mode,
          refundedInr: fromPaise(refundPaise),
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    return {
      shipment: serializeShipment(updated),
      refundedInr: fromPaise(refundPaise),
      awbNumber: updated.awbNumber,
      orderNumber: updated.orderNumber,
    };
  });

  await invalidateTrackingCache([result.orderNumber, result.awbNumber]);

  return {
    shipment: result.shipment,
    refundedInr: result.refundedInr,
  };
}
