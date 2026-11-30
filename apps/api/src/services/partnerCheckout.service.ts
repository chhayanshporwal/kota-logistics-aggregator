import { randomBytes } from 'crypto';
import {
  Prisma,
  type CheckoutPaymentFlow,
  type CheckoutSessionStatus,
  type PartnerSplitStatus,
  type PaymentMode,
} from '@prisma/client';
import {
  CHECKOUT_PAYMENT_FLOWS,
  DELIVERY_VERIFICATION_MODES,
  FULFILLMENT_MODES,
  PAYMENT_MODES,
  SERVICE_TYPES,
  SHIPMENT_TYPES,
  type AddressInfo,
  type CarrierCapabilityGapDto,
  type CheckoutSessionCreatedDto,
  type ConfirmCheckoutResponseDto,
  type DimensionsCm,
  type PartnerShipmentStatusDto,
  type PublicCheckoutRateOptionDto,
  type PublicCheckoutRatesResponseDto,
  type PublicCheckoutSessionDto,
  type RateCompareResponseDto,
} from '@mca/shared';
import { z } from 'zod';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { createStorageAdapter, type IStorageAdapter } from '../storage/storage.adapter';
import { assertAllowedOriginPincode } from '../utils/originGuard';
import { ensureInvoiceForShipment } from './invoice.service';
import { generateAndStoreShippingLabel } from './label.service';
import { computeFourWaySplitPaise, serializeVendorSplitStatement } from './partnerSplit.service';
import { emitPartnerWebhookBestEffort } from './partnerWebhook.service';
import { PaymentGatewayError, verifyPaymentSignature } from './paymentGateway.stub';
import {
  CarrierCapabilityRejectedError,
  compareRates,
  getAuthoritativeQuoteForBooking,
  rateCompareSchema,
} from './rateComparison.service';
import {
  addressSchema,
  EWAY_BILL_REGEX,
  generateOrderNumber,
  ShipmentError,
} from './shipment.service';
import { creditWallet, debitWallet, fromPaise, toPaise } from './wallet.service';

export class CheckoutError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'CheckoutError';
  }
}

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

const optionalHttpUrl = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .max(500)
    .url('URL must be valid http(s)')
    .refine((u) => /^https?:\/\//i.test(u), 'URL must use http:// or https://')
    .optional(),
);

export const createPartnerCheckoutSessionSchema = z
  .object({
    externalOrderId: z.string().trim().min(2, 'externalOrderId is required').max(100),
    itemsSummary: z.string().trim().min(2, 'itemsSummary is required').max(500),
    goodsAmountInr: z.coerce.number().finite().positive('goodsAmountInr must be > 0').max(10_000_000),
    pickupAddress: addressSchema,
    customerAddress: addressSchema,
    deadWeightKg: z.coerce.number().finite().positive('deadWeightKg must be > 0').max(50000),
    lengthCm: z.coerce.number().finite().positive().max(1000).optional(),
    widthCm: z.coerce.number().finite().positive().max(1000).optional(),
    heightCm: z.coerce.number().finite().positive().max(1000).optional(),
    pieceCount: z.coerce.number().int().min(1).max(500).default(1),
    declaredValueInr: z.coerce.number().finite().positive().max(100_000_000).optional(),
    isFragile: z.boolean().default(false),
    isCritical: z.boolean().default(false),
    isOdaPincode: z.boolean().default(false),
    deliveryVerificationMode: z.enum(DELIVERY_VERIFICATION_MODES).default('STANDARD'),
    insuranceOpted: z.boolean().default(false),
    allowCustomerOptionChanges: z.boolean().default(true),
    allowPrepaid: z.boolean().default(true),
    allowCod: z.boolean().default(true),
    billingMode: z.enum(CHECKOUT_PAYMENT_FLOWS).default('PREPAID_SPLIT'),
    returnUrl: optionalHttpUrl,
    cancelUrl: optionalHttpUrl,
  })
  .refine(
    (d) => {
      const dims = [d.lengthCm, d.widthCm, d.heightCm].filter((v) => v !== undefined).length;
      return dims === 0 || dims === 3;
    },
    { message: 'Provide all three dimensions (lengthCm, widthCm, heightCm) or omit all three' },
  )
  .refine((d) => d.billingMode === 'VENDOR_WALLET' || d.allowPrepaid || d.allowCod, {
    message: 'At least one customer payment method (allowPrepaid or allowCod) must be enabled',
  });

export const partnerDirectShipmentSchema = z
  .object({
    externalOrderId: z.string().trim().min(2, 'externalOrderId is required').max(100),
    carrierCode: z.string().trim().min(1, 'carrierCode is required').max(50),
    serviceType: z.enum(SERVICE_TYPES),
    fulfillmentMode: z.enum(FULFILLMENT_MODES).default('PICKUP'),
    paymentMode: z.enum(PAYMENT_MODES).default('PREPAID'),
    codAmountInr: z.coerce.number().finite().positive().max(100_000_000).optional(),
    declaredValueInr: z.coerce.number().finite().positive().max(100_000_000),
    ewayBillNo: z.preprocess(emptyToUndefined, z.string().trim().optional()),
    weightKg: z.coerce.number().finite().positive().max(50000),
    dimensionsCm: z
      .object({
        length: z.coerce.number().finite().positive().max(1000),
        width: z.coerce.number().finite().positive().max(1000),
        height: z.coerce.number().finite().positive().max(1000),
      })
      .optional(),
    shipmentType: z.enum(SHIPMENT_TYPES).default('PARCEL'),
    origin: addressSchema,
    destination: addressSchema,
    pieceCount: z.coerce.number().int().min(1).max(500).default(1),
    isFragile: z.boolean().default(false),
    isCritical: z.boolean().default(false),
    isOdaPincode: z.boolean().default(false),
    deliveryVerificationMode: z.enum(DELIVERY_VERIFICATION_MODES).default('STANDARD'),
    specialHandlingNotes: z.preprocess(emptyToUndefined, z.string().trim().max(300).optional()),
    insuranceOpted: z.boolean().default(false),
  })
  .refine((d) => !(d.paymentMode === 'COD' && (!d.codAmountInr || d.codAmountInr <= 0)), {
    message: 'codAmountInr is required when paymentMode is COD',
  });

export const publicCheckoutRatesSchema = z.object({
  paymentMode: z.enum(PAYMENT_MODES).optional(),
  isFragile: z.boolean().optional(),
  isCritical: z.boolean().optional(),
  isOdaPincode: z.boolean().optional(),
  deliveryVerificationMode: z.enum(DELIVERY_VERIFICATION_MODES).optional(),
  insuranceOpted: z.boolean().optional(),
});

export const confirmPublicCheckoutSchema = z.object({
  carrierCode: z.string().trim().min(1, 'carrierCode is required').max(50),
  serviceType: z.enum(SERVICE_TYPES),
  paymentMode: z.enum(PAYMENT_MODES).optional(),
  isFragile: z.boolean().optional(),
  isCritical: z.boolean().optional(),
  isOdaPincode: z.boolean().optional(),
  deliveryVerificationMode: z.enum(DELIVERY_VERIFICATION_MODES).optional(),
  insuranceOpted: z.boolean().optional(),
  paymentConfirmation: z
    .object({
      gatewayOrderId: z.string().trim().min(1),
      gatewayPaymentId: z.string().trim().min(1),
      gatewaySignature: z.string().trim().min(1),
    })
    .optional(),
});

function buildCheckoutUrl(sessionToken: string): string {
  const origin = env.webOrigin.split(',')[0].trim().replace(/\/$/, '');
  return `${origin}/checkout/${sessionToken}`;
}

function buildReturnUrlWithParams(
  returnUrl: string | null,
  params: {
    externalOrderId: string;
    orderNumber: string;
    awbNumber: string;
    paymentFlow: CheckoutPaymentFlow;
  },
): string | null {
  if (!returnUrl) return null;
  try {
    const url = new URL(returnUrl);
    url.searchParams.set('externalOrderId', params.externalOrderId);
    url.searchParams.set('orderNumber', params.orderNumber);
    url.searchParams.set('awbNumber', params.awbNumber);
    url.searchParams.set('paymentFlow', params.paymentFlow);
    return url.toString();
  } catch {
    return null;
  }
}

export async function createPartnerCheckoutSession(
  vendorUserId: string,
  rawInput: z.input<typeof createPartnerCheckoutSessionSchema>,
): Promise<CheckoutSessionCreatedDto> {
  const input = createPartnerCheckoutSessionSchema.parse(rawInput);
  assertAllowedOriginPincode(input.pickupAddress.pincode);

  const existing = await prisma.partnerCheckoutSession.findUnique({
    where: {
      vendorUserId_externalOrderId: {
        vendorUserId,
        externalOrderId: input.externalOrderId,
      },
    },
  });

  if (existing) {
    return {
      sessionId: existing.id,
      sessionToken: existing.sessionToken,
      externalOrderId: existing.externalOrderId,
      billingMode: existing.billingMode,
      checkoutUrl: buildCheckoutUrl(existing.sessionToken),
      expiresAt: existing.expiresAt.toISOString(),
      idempotentReplay: true,
    };
  }

  const sessionToken = randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
  const declaredValue = input.declaredValueInr ?? input.goodsAmountInr;

  const created = await prisma.partnerCheckoutSession.create({
    data: {
      sessionToken,
      vendorUserId,
      externalOrderId: input.externalOrderId,
      itemsSummary: input.itemsSummary,
      goodsAmountInr: input.goodsAmountInr.toFixed(2),
      pickupAddressJson: input.pickupAddress as unknown as Prisma.InputJsonValue,
      customerAddressJson: input.customerAddress as unknown as Prisma.InputJsonValue,
      deadWeightKg: input.deadWeightKg.toFixed(3),
      lengthCm: input.lengthCm !== undefined ? input.lengthCm.toFixed(2) : null,
      widthCm: input.widthCm !== undefined ? input.widthCm.toFixed(2) : null,
      heightCm: input.heightCm !== undefined ? input.heightCm.toFixed(2) : null,
      pieceCount: input.pieceCount,
      declaredValueInr: declaredValue.toFixed(2),
      isFragile: input.isFragile,
      isCritical: input.isCritical,
      isOdaPincode: input.isOdaPincode,
      deliveryVerificationMode: input.deliveryVerificationMode,
      insuranceOpted: input.insuranceOpted,
      allowCustomerOptionChanges: input.allowCustomerOptionChanges,
      allowPrepaid: input.allowPrepaid,
      allowCod: input.allowCod,
      billingMode: input.billingMode,
      returnUrl: input.returnUrl ?? null,
      cancelUrl: input.cancelUrl ?? null,
      status: 'OPEN',
      expiresAt,
    },
  });

  return {
    sessionId: created.id,
    sessionToken: created.sessionToken,
    externalOrderId: created.externalOrderId,
    billingMode: created.billingMode,
    checkoutUrl: buildCheckoutUrl(created.sessionToken),
    expiresAt: created.expiresAt.toISOString(),
    idempotentReplay: false,
  };
}

export async function comparePartnerRates(
  rawInput: z.input<typeof rateCompareSchema>,
  deps: { registry?: CarrierRegistry } = {},
): Promise<RateCompareResponseDto> {
  const input = rateCompareSchema.parse(rawInput);
  const originPincode = input.originPincode ?? env.kotaHubPincode;
  assertAllowedOriginPincode(originPincode);

  return compareRates(
    { ...input, originPincode },
    { userRole: 'VENDOR', registry: deps.registry },
  );
}

export async function createPartnerDirectShipment(
  vendorUserId: string,
  rawIdempotencyKey: string,
  rawInput: z.input<typeof partnerDirectShipmentSchema>,
  deps: { registry?: CarrierRegistry; storage?: IStorageAdapter } = {},
): Promise<PartnerShipmentStatusDto & { idempotentReplay: boolean }> {
  const input = partnerDirectShipmentSchema.parse(rawInput);
  const idempotencyKey = rawIdempotencyKey.trim();
  if (!idempotencyKey) {
    throw new ShipmentError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required');
  }

  assertAllowedOriginPincode(input.origin.pincode);

  const existingReplay = await prisma.shipment.findUnique({
    where: { userId_idempotencyKey: { userId: vendorUserId, idempotencyKey } },
    include: {
      carrier: { select: { code: true, name: true } },
      partnerPaymentSplit: true,
    },
  });

  if (existingReplay) {
    if (
      existingReplay.externalOrderId !== input.externalOrderId ||
      existingReplay.carrier.code !== input.carrierCode.trim().toUpperCase() ||
      existingReplay.serviceType !== input.serviceType
    ) {
      throw new ShipmentError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key already used for a different shipment payload',
      );
    }

    return {
      shipmentId: existingReplay.id,
      externalOrderId: existingReplay.externalOrderId,
      orderNumber: existingReplay.orderNumber,
      awbNumber: existingReplay.awbNumber,
      carrierCode: existingReplay.carrier.code,
      carrierName: existingReplay.carrier.name,
      canonicalStatus: existingReplay.canonicalStatus,
      trackingUrl: `/track/${existingReplay.awbNumber ?? existingReplay.orderNumber}`,
      labelUrl: existingReplay.labelUrl ? `/api/v1/shipments/${existingReplay.id}/label` : null,
      split: existingReplay.partnerPaymentSplit
        ? serializeVendorSplitStatement({
            ...existingReplay.partnerPaymentSplit,
            shipment: {
              externalOrderId: existingReplay.externalOrderId,
              orderNumber: existingReplay.orderNumber,
              awbNumber: existingReplay.awbNumber,
            },
            carrier: existingReplay.carrier,
          })
        : null,
      createdAt: existingReplay.createdAt.toISOString(),
      updatedAt: existingReplay.updatedAt.toISOString(),
      idempotentReplay: true,
    };
  }

  if (input.declaredValueInr > env.ewayBillThresholdInr) {
    if (!input.ewayBillNo || !EWAY_BILL_REGEX.test(input.ewayBillNo)) {
      throw new ShipmentError(
        400,
        'EWAY_BILL_REQUIRED',
        `A valid 12-digit e-Way Bill number is required when declared value exceeds ₹${env.ewayBillThresholdInr}`,
      );
    }
  } else if (input.ewayBillNo && !EWAY_BILL_REGEX.test(input.ewayBillNo)) {
    throw new ShipmentError(400, 'INVALID_EWAY_BILL', 'e-Way Bill number must be a 12-digit numeric code');
  }

  let quoteLookup;
  try {
    quoteLookup = await getAuthoritativeQuoteForBooking({
      carrierCode: input.carrierCode,
      serviceType: input.serviceType,
      originPincode: input.origin.pincode,
      destinationPincode: input.destination.pincode,
      weightKg: input.weightKg,
      dimensionsCm: input.dimensionsCm,
      paymentMode: input.paymentMode,
      declaredValueInr: input.declaredValueInr,
      codAmountInr: input.codAmountInr ?? 0,
      shipmentType: input.shipmentType,
      userRole: 'VENDOR',
      pieceCount: input.pieceCount,
      isFragile: input.isFragile,
      isCritical: input.isCritical,
      isOdaPincode: input.isOdaPincode,
      deliveryVerificationMode: input.deliveryVerificationMode,
      insuranceOpted: input.insuranceOpted,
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
  const orderNumber = generateOrderNumber();
  const splitPaise = computeFourWaySplitPaise({
    paymentFlow: 'VENDOR_WALLET',
    goodsAmountPaise: Math.round(input.declaredValueInr * 100),
    deliveryFeePaise: Math.round(pricing.finalPriceInr * 100),
    carrierCostPaise: Math.round(pricing.carrierCostInr * 100),
    codFeePaise: Math.round(pricing.codFeeInr * 100),
    insuranceFeePaise: Math.round(pricing.insuranceFeeInr * 100),
    gstPaise: Math.round(pricing.gstInr * 100),
  });

  const tx1 = await prisma.$transaction(async (tx) => {
    await debitWallet({
      userId: vendorUserId,
      amountInr: pricing.finalPriceInr,
      category: 'SHIPMENT_BOOKING',
      idempotencyKey: `partner-booking:${vendorUserId}:${idempotencyKey}`,
      referenceId: orderNumber,
      tx,
    });

    const created = await tx.shipment.create({
      data: {
        orderNumber,
        userId: vendorUserId,
        carrierId: carrier.id,
        direction: 'FORWARD',
        serviceType: input.serviceType,
        fulfillmentMode: input.fulfillmentMode,
        paymentMode: input.paymentMode,
        codAmount: input.paymentMode === 'COD' ? input.codAmountInr!.toFixed(2) : null,
        declaredValue: input.declaredValueInr.toFixed(2),
        ewayBillNo: input.ewayBillNo ?? null,
        originJson: input.origin as unknown as Prisma.InputJsonValue,
        destJson: input.destination as unknown as Prisma.InputJsonValue,
        pickupAddressJson: input.origin as unknown as Prisma.InputJsonValue,
        externalOrderId: input.externalOrderId,
        declaredWeightKg: input.weightKg.toFixed(3),
        dimensionsJson: input.dimensionsCm
          ? (input.dimensionsCm as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        chargeableWeightKg: quote.chargeableWeightKg.toFixed(3),
        carrierCostInr: pricing.carrierCostInr.toFixed(2),
        codFeeInr: pricing.codFeeInr.toFixed(2),
        customerPriceInr: pricing.finalPriceInr.toFixed(2),
        gstInr: pricing.gstInr.toFixed(2),
        passThroughEdd: quote.passThroughEdd,
        canonicalStatus: 'BOOKED',
        idempotencyKey,
        bookingChannel: 'PARTNER_API',
        pieceCount: input.pieceCount,
        isFragile: input.isFragile,
        isCritical: input.isCritical,
        isOdaPincode: input.isOdaPincode,
        deliveryVerificationMode: input.deliveryVerificationMode,
        specialHandlingNotes: input.specialHandlingNotes ?? null,
        insuranceOpted: input.insuranceOpted,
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
        rawCarrierStatus: 'PARTNER_API_BOOKED',
        location: input.origin.city,
        remarks: `Partner API order ${input.externalOrderId} booked`,
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    const split = await tx.partnerPaymentSplit.create({
      data: {
        shipmentId: created.id,
        vendorUserId,
        carrierId: carrier.id,
        paymentFlow: 'VENDOR_WALLET',
        splitStatus: 'SETTLED_VIA_VENDOR_WALLET',
        carrierPayableStatus: 'ACCRUED',
        goodsAmountInr: fromPaise(splitPaise.goodsAmountPaise),
        deliveryFeeInr: fromPaise(splitPaise.deliveryFeePaise),
        totalCollectedInr: fromPaise(splitPaise.totalCollectedPaise),
        carrierShareInr: fromPaise(splitPaise.carrierSharePaise),
        gstReserveInr: fromPaise(splitPaise.gstReservePaise),
        mcaNetMarginInr: fromPaise(splitPaise.mcaNetMarginPaise),
        vendorNetPayableInr: fromPaise(splitPaise.vendorNetPayablePaise),
      },
    });

    return { shipment: created, split };
  });

  let creation;
  try {
    if (!adapter) {
      throw new Error(`No carrier adapter available for ${carrier.code}`);
    }
    creation = await adapter.createShipment({
      orderNumber: tx1.shipment.orderNumber,
      fulfillmentMode: input.fulfillmentMode,
      paymentMode: input.paymentMode,
      codAmountInr: input.codAmountInr,
      declaredValueInr: input.declaredValueInr,
      ewayBillNo: input.ewayBillNo,
      weightKg: quote.chargeableWeightKg,
      dimensionsCm: input.dimensionsCm,
      serviceType: input.serviceType,
      origin: input.origin,
      destination: input.destination,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Carrier booking failed';
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${tx1.shipment.id}::uuid FOR UPDATE`;
      await tx.shipment.update({
        where: { id: tx1.shipment.id },
        data: { canonicalStatus: 'CANCELLED' },
      });
      await tx.partnerPaymentSplit.update({
        where: { id: tx1.split.id },
        data: {
          splitStatus: 'CANCELLED_REFUNDED',
          carrierPayableStatus: 'REVERSED',
          vendorNetPayableInr: '0.00',
        },
      });
      await creditWallet({
        userId: vendorUserId,
        amountInr: pricing.finalPriceInr,
        category: 'BOOKING_REVERSAL',
        idempotencyKey: `partner-reversal:${tx1.shipment.id}`,
        referenceId: tx1.shipment.id,
        tx,
      });
    });

    throw new ShipmentError(
      502,
      'CARRIER_BOOKING_FAILED',
      `Carrier booking failed and funds were reversed to wallet: ${errMsg}`,
    );
  }

  const storage = deps.storage ?? createStorageAdapter();
  const { storageKey } = await generateAndStoreShippingLabel(
    {
      orderNumber: tx1.shipment.orderNumber,
      awbNumber: creation.awbNumber,
      carrierName: carrier.name,
      carrierCode: carrier.code,
      serviceType: input.serviceType,
      fulfillmentMode: input.fulfillmentMode,
      paymentMode: input.paymentMode,
      codAmountInr: input.paymentMode === 'COD' ? input.codAmountInr!.toFixed(2) : null,
      declaredValueInr: input.declaredValueInr.toFixed(2),
      ewayBillNo: input.ewayBillNo ?? null,
      declaredWeightKg: input.weightKg.toFixed(3),
      chargeableWeightKg: quote.chargeableWeightKg.toFixed(3),
      routingCode: creation.routingCode ?? null,
      origin: input.origin,
      destination: input.destination,
      pieceCount: input.pieceCount,
      isFragile: input.isFragile,
      isCritical: input.isCritical,
      isOdaPincode: input.isOdaPincode,
      deliveryVerificationMode: input.deliveryVerificationMode,
      specialHandlingNotes: input.specialHandlingNotes ?? null,
      insuranceOpted: input.insuranceOpted,
    },
    storage,
  );

  const finalized = await prisma.$transaction(async (tx) => {
    const updated = await tx.shipment.update({
      where: { id: tx1.shipment.id },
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
        shipmentId: updated.id,
        canonicalStatus: 'LABEL_GENERATED',
        rawCarrierStatus: 'LABEL_GENERATED',
        location: input.origin.city,
        remarks: `AWB ${creation.awbNumber} & 4x6 label generated`,
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    return updated;
  });

  try {
    await ensureInvoiceForShipment(finalized.id, storage);
  } catch {
    // Lazy fallback supported
  }

  const vendorSplit = serializeVendorSplitStatement({
    ...tx1.split,
    shipment: {
      externalOrderId: finalized.externalOrderId,
      orderNumber: finalized.orderNumber,
      awbNumber: finalized.awbNumber,
    },
    carrier: finalized.carrier,
  });

  await emitPartnerWebhookBestEffort({
    vendorUserId,
    eventType: 'shipment.booked',
    data: {
      shipmentId: finalized.id,
      externalOrderId: finalized.externalOrderId,
      orderNumber: finalized.orderNumber,
      awbNumber: finalized.awbNumber,
      carrierCode: finalized.carrier.code,
      carrierName: finalized.carrier.name,
      canonicalStatus: finalized.canonicalStatus,
      trackingUrl: `/track/${finalized.awbNumber ?? finalized.orderNumber}`,
      split: vendorSplit,
    },
  });

  return {
    shipmentId: finalized.id,
    externalOrderId: finalized.externalOrderId,
    orderNumber: finalized.orderNumber,
    awbNumber: finalized.awbNumber,
    carrierCode: finalized.carrier.code,
    carrierName: finalized.carrier.name,
    canonicalStatus: finalized.canonicalStatus,
    trackingUrl: `/track/${finalized.awbNumber ?? finalized.orderNumber}`,
    labelUrl: `/api/v1/shipments/${finalized.id}/label`,
    split: vendorSplit,
    createdAt: finalized.createdAt.toISOString(),
    updatedAt: finalized.updatedAt.toISOString(),
    idempotentReplay: false,
  };
}

export async function getPartnerShipmentByExternalOrderId(
  vendorUserId: string,
  externalOrderId: string,
): Promise<PartnerShipmentStatusDto> {
  const s = await prisma.shipment.findFirst({
    where: { userId: vendorUserId, externalOrderId: externalOrderId.trim() },
    include: {
      carrier: { select: { code: true, name: true } },
      partnerPaymentSplit: true,
    },
    orderBy: [{ createdAt: 'desc' }],
  });

  if (!s) {
    throw new CheckoutError(
      404,
      'PARTNER_SHIPMENT_NOT_FOUND',
      `No shipment found for externalOrderId "${externalOrderId}"`,
    );
  }

  return {
    shipmentId: s.id,
    externalOrderId: s.externalOrderId,
    orderNumber: s.orderNumber,
    awbNumber: s.awbNumber,
    carrierCode: s.carrier.code,
    carrierName: s.carrier.name,
    canonicalStatus: s.canonicalStatus,
    trackingUrl: `/track/${s.awbNumber ?? s.orderNumber}`,
    labelUrl: s.labelUrl ? `/api/v1/shipments/${s.id}/label` : null,
    split: s.partnerPaymentSplit
      ? serializeVendorSplitStatement({
          ...s.partnerPaymentSplit,
          shipment: {
            externalOrderId: s.externalOrderId,
            orderNumber: s.orderNumber,
            awbNumber: s.awbNumber,
          },
          carrier: s.carrier,
        })
      : null,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

// ── Public Hosted Checkout (/api/v1/checkout/:token/*) ─────────────────────

function serializeCompletedReceipt(params: {
  sessionToken: string;
  externalOrderId: string;
  returnUrl: string | null;
  shipment: {
    orderNumber: string;
    awbNumber: string | null;
    carrier: { code: string; name: string };
  };
  split: {
    paymentFlow: CheckoutPaymentFlow;
    goodsAmountInr: Prisma.Decimal;
    deliveryFeeInr: Prisma.Decimal;
    totalCollectedInr: Prisma.Decimal;
    pgVendorTransferRef: string | null;
  };
  idempotentReplay: boolean;
}): ConfirmCheckoutResponseDto {
  const awb = params.shipment.awbNumber ?? params.shipment.orderNumber;
  return {
    sessionToken: params.sessionToken,
    externalOrderId: params.externalOrderId,
    orderNumber: params.shipment.orderNumber,
    awbNumber: awb,
    carrierCode: params.shipment.carrier.code,
    carrierName: params.shipment.carrier.name,
    paymentFlow: params.split.paymentFlow,
    goodsAmountInr: fromPaise(toPaise(params.split.goodsAmountInr)),
    deliveryFeeInr: fromPaise(toPaise(params.split.deliveryFeeInr)),
    totalCollectedInr: fromPaise(toPaise(params.split.totalCollectedInr)),
    pgVendorTransferRef: params.split.pgVendorTransferRef,
    trackingUrl: `/track/${awb}`,
    returnUrlWithParams: buildReturnUrlWithParams(params.returnUrl, {
      externalOrderId: params.externalOrderId,
      orderNumber: params.shipment.orderNumber,
      awbNumber: awb,
      paymentFlow: params.split.paymentFlow,
    }),
    idempotentReplay: params.idempotentReplay,
  };
}

export async function getPublicCheckoutSession(token: string): Promise<PublicCheckoutSessionDto> {
  const session = await prisma.partnerCheckoutSession.findUnique({
    where: { sessionToken: token.trim() },
    include: {
      vendor: {
        select: { name: true, vendorProfile: { select: { businessName: true } } },
      },
      shipment: {
        include: { carrier: { select: { code: true, name: true } } },
      },
      split: true,
    },
  });

  if (!session) {
    throw new CheckoutError(404, 'CHECKOUT_SESSION_NOT_FOUND', 'Checkout link is invalid or not found');
  }

  let currentStatus: CheckoutSessionStatus = session.status;
  if (currentStatus === 'OPEN' && session.expiresAt < new Date()) {
    currentStatus = 'EXPIRED';
    await prisma.partnerCheckoutSession.update({
      where: { id: session.id },
      data: { status: 'EXPIRED' },
    });
  }

  const pickup = session.pickupAddressJson as unknown as AddressInfo;
  const customer = session.customerAddressJson as unknown as AddressInfo;
  const dims: DimensionsCm | null =
    session.lengthCm && session.widthCm && session.heightCm
      ? {
          length: Number(session.lengthCm),
          width: Number(session.widthCm),
          height: Number(session.heightCm),
        }
      : null;

  return {
    sessionToken: session.sessionToken,
    vendorBusinessName: session.vendor.vendorProfile?.businessName ?? session.vendor.name,
    externalOrderId: session.externalOrderId,
    itemsSummary: session.itemsSummary,
    goodsAmountInr: fromPaise(toPaise(session.goodsAmountInr)),
    pickupCity: pickup.city,
    pickupPincode: pickup.pincode,
    customerAddress: customer,
    deadWeightKg: Number(session.deadWeightKg),
    dimensionsCm: dims,
    pieceCount: session.pieceCount,
    declaredValueInr: Number(session.declaredValueInr),
    isFragile: session.isFragile,
    isCritical: session.isCritical,
    isOdaPincode: session.isOdaPincode,
    deliveryVerificationMode: session.deliveryVerificationMode,
    insuranceOpted: session.insuranceOpted,
    allowCustomerOptionChanges: session.allowCustomerOptionChanges,
    allowPrepaid: session.allowPrepaid,
    allowCod: session.allowCod,
    billingMode: session.billingMode,
    status: currentStatus,
    expiresAt: session.expiresAt.toISOString(),
    completedAt: session.completedAt ? session.completedAt.toISOString() : null,
    cancelUrl: session.cancelUrl,
    receipt:
      currentStatus === 'COMPLETED' && session.shipment && session.split
        ? serializeCompletedReceipt({
            sessionToken: session.sessionToken,
            externalOrderId: session.externalOrderId,
            returnUrl: session.returnUrl,
            shipment: session.shipment,
            split: session.split,
            idempotentReplay: true,
          })
        : null,
  };
}

function resolveCheckoutPaymentModeAndFlow(
  session: {
    billingMode: CheckoutPaymentFlow;
    allowPrepaid: boolean;
    allowCod: boolean;
  },
  requestedMode?: PaymentMode,
): { paymentMode: PaymentMode; paymentFlow: CheckoutPaymentFlow } {
  if (session.billingMode === 'VENDOR_WALLET') {
    return { paymentMode: 'PREPAID', paymentFlow: 'VENDOR_WALLET' };
  }

  const mode =
    requestedMode ??
    (session.billingMode === 'COD_SPLIT' && session.allowCod
      ? 'COD'
      : session.allowPrepaid
        ? 'PREPAID'
        : 'COD');

  if (mode === 'PREPAID' && !session.allowPrepaid) {
    throw new CheckoutError(400, 'PREPAID_NOT_ALLOWED', 'Prepaid online split is disabled for this checkout');
  }
  if (mode === 'COD' && !session.allowCod) {
    throw new CheckoutError(400, 'COD_NOT_ALLOWED', 'Cash on Delivery is disabled for this checkout');
  }

  return {
    paymentMode: mode,
    paymentFlow: mode === 'COD' ? 'COD_SPLIT' : 'PREPAID_SPLIT',
  };
}

export async function comparePublicCheckoutRates(
  token: string,
  rawInput: z.input<typeof publicCheckoutRatesSchema>,
  deps: { registry?: CarrierRegistry } = {},
): Promise<PublicCheckoutRatesResponseDto> {
  const input = publicCheckoutRatesSchema.parse(rawInput);
  const session = await prisma.partnerCheckoutSession.findUnique({
    where: { sessionToken: token.trim() },
  });

  if (!session) {
    throw new CheckoutError(404, 'CHECKOUT_SESSION_NOT_FOUND', 'Checkout link is invalid or not found');
  }
  if (session.status === 'EXPIRED' || (session.status === 'OPEN' && session.expiresAt < new Date())) {
    if (session.status === 'OPEN') {
      await prisma.partnerCheckoutSession.update({
        where: { id: session.id },
        data: { status: 'EXPIRED' },
      });
    }
    throw new CheckoutError(410, 'CHECKOUT_SESSION_EXPIRED', 'This checkout session has expired');
  }
  if (session.status === 'CANCELLED') {
    throw new CheckoutError(410, 'CHECKOUT_SESSION_CANCELLED', 'This checkout session was cancelled');
  }

  const { paymentMode } = resolveCheckoutPaymentModeAndFlow(session, input.paymentMode);
  const pickup = session.pickupAddressJson as unknown as AddressInfo;
  const customer = session.customerAddressJson as unknown as AddressInfo;
  const canCustomize = session.allowCustomerOptionChanges;

  const res = await compareRates(
    {
      originPincode: pickup.pincode,
      destinationPincode: customer.pincode,
      weightKg: Number(session.deadWeightKg),
      lengthCm: session.lengthCm ? Number(session.lengthCm) : undefined,
      widthCm: session.widthCm ? Number(session.widthCm) : undefined,
      heightCm: session.heightCm ? Number(session.heightCm) : undefined,
      paymentMode,
      declaredValueInr: Number(session.declaredValueInr),
      codAmountInr: paymentMode === 'COD' ? Number(session.goodsAmountInr) : undefined,
      shipmentType: 'PARCEL',
      pieceCount: session.pieceCount,
      isFragile: canCustomize && input.isFragile !== undefined ? input.isFragile : session.isFragile,
      isCritical:
        canCustomize && input.isCritical !== undefined ? input.isCritical : session.isCritical,
      isOdaPincode:
        canCustomize && input.isOdaPincode !== undefined
          ? input.isOdaPincode
          : session.isOdaPincode,
      deliveryVerificationMode:
        canCustomize && input.deliveryVerificationMode !== undefined
          ? input.deliveryVerificationMode
          : session.deliveryVerificationMode,
      insuranceOpted:
        canCustomize && input.insuranceOpted !== undefined
          ? input.insuranceOpted
          : session.insuranceOpted,
    },
    { userRole: 'VENDOR', registry: deps.registry },
  );

  const safeOptions: PublicCheckoutRateOptionDto[] = res.options.map((opt) => ({
    carrierId: opt.carrierId,
    carrierCode: opt.carrierCode,
    carrierName: opt.carrierName,
    segment: opt.segment,
    serviceType: opt.serviceType,
    serviceName: opt.serviceName,
    zone: opt.zone,
    chargeableWeightKg: opt.chargeableWeightKg,
    gstRatePct: opt.gstRatePct,
    gstInr: opt.gstInr,
    finalPriceInr: opt.finalPriceInr,
    eddMinDays: opt.eddMinDays,
    eddMaxDays: opt.eddMaxDays,
    passThroughEdd: opt.passThroughEdd,
    estimatedDeliveryDate: opt.estimatedDeliveryDate,
    tags: opt.tags,
    recommendedScore: opt.recommendedScore,
    insuranceFeeInr: opt.insuranceFeeInr ?? 0,
    insuranceAvailable: Boolean(opt.insuranceAvailable),
    effectiveCoverageCapInr: opt.effectiveCoverageCapInr ?? 0,
    supportsFragile: Boolean(opt.supportsFragile),
    supportsCriticalCargo: Boolean(opt.supportsCriticalCargo),
    supportsOtpPod: Boolean(opt.supportsOtpPod),
    supportsSignaturePhotoPod: Boolean(opt.supportsSignaturePhotoPod),
    supportsMultiPiece: Boolean(opt.supportsMultiPiece),
  }));

  return {
    paymentMode,
    zone: res.zone,
    options: safeOptions,
    ineligibleCarriers: res.ineligibleCarriers ?? [],
    eligibleCount: res.eligibleCount ?? safeOptions.length,
    ineligibleCount: res.ineligibleCount ?? (res.ineligibleCarriers?.length ?? 0),
  };
}

interface LockedCheckoutSessionRow {
  id: string;
  session_token: string;
  vendor_user_id: string;
  external_order_id: string;
  items_summary: string;
  goods_amount_inr: Prisma.Decimal;
  pickup_address_json: Prisma.JsonValue;
  customer_address_json: Prisma.JsonValue;
  dead_weight_kg: Prisma.Decimal;
  length_cm: Prisma.Decimal | null;
  width_cm: Prisma.Decimal | null;
  height_cm: Prisma.Decimal | null;
  piece_count: number;
  declared_value_inr: Prisma.Decimal;
  is_fragile: boolean;
  is_critical: boolean;
  is_oda_pincode: boolean;
  delivery_verification_mode: 'STANDARD' | 'OTP_VERIFIED' | 'SIGNATURE_PHOTO_POD';
  insurance_opted: boolean;
  allow_customer_option_changes: boolean;
  allow_prepaid: boolean;
  allow_cod: boolean;
  billing_mode: CheckoutPaymentFlow;
  return_url: string | null;
  status: CheckoutSessionStatus;
  shipment_id: string | null;
  expires_at: Date;
}

export async function confirmPublicCheckoutSession(
  token: string,
  rawInput: z.input<typeof confirmPublicCheckoutSchema>,
  deps: { registry?: CarrierRegistry; storage?: IStorageAdapter } = {},
): Promise<ConfirmCheckoutResponseDto> {
  const input = confirmPublicCheckoutSchema.parse(rawInput);
  const cleanToken = token.trim();

  const initialSession = await prisma.partnerCheckoutSession.findUnique({
    where: { sessionToken: cleanToken },
    include: {
      shipment: { include: { carrier: { select: { code: true, name: true } } } },
      split: true,
    },
  });

  if (!initialSession) {
    throw new CheckoutError(404, 'CHECKOUT_SESSION_NOT_FOUND', 'Checkout link is invalid or not found');
  }

  if (initialSession.status === 'COMPLETED' && initialSession.shipment && initialSession.split) {
    return serializeCompletedReceipt({
      sessionToken: initialSession.sessionToken,
      externalOrderId: initialSession.externalOrderId,
      returnUrl: initialSession.returnUrl,
      shipment: initialSession.shipment,
      split: initialSession.split,
      idempotentReplay: true,
    });
  }

  if (
    initialSession.status === 'EXPIRED' ||
    (initialSession.status === 'OPEN' && initialSession.expiresAt < new Date())
  ) {
    if (initialSession.status === 'OPEN') {
      await prisma.partnerCheckoutSession.update({
        where: { id: initialSession.id },
        data: { status: 'EXPIRED' },
      });
    }
    throw new CheckoutError(410, 'CHECKOUT_SESSION_EXPIRED', 'This checkout session has expired');
  }

  if (initialSession.status === 'CANCELLED') {
    throw new CheckoutError(410, 'CHECKOUT_SESSION_CANCELLED', 'This checkout session was cancelled');
  }

  const pickup = initialSession.pickupAddressJson as unknown as AddressInfo;
  const customer = initialSession.customerAddressJson as unknown as AddressInfo;
  assertAllowedOriginPincode(pickup.pincode);

  const canCustomize = initialSession.allowCustomerOptionChanges;
  const effectiveFragile =
    canCustomize && input.isFragile !== undefined ? input.isFragile : initialSession.isFragile;
  const effectiveCritical =
    canCustomize && input.isCritical !== undefined ? input.isCritical : initialSession.isCritical;
  const effectiveOda =
    canCustomize && input.isOdaPincode !== undefined
      ? input.isOdaPincode
      : initialSession.isOdaPincode;
  const effectiveVerification =
    canCustomize && input.deliveryVerificationMode !== undefined
      ? input.deliveryVerificationMode
      : initialSession.deliveryVerificationMode;
  const effectiveInsurance =
    canCustomize && input.insuranceOpted !== undefined
      ? input.insuranceOpted
      : initialSession.insuranceOpted;

  const dimensionsCm: DimensionsCm | undefined =
    initialSession.lengthCm && initialSession.widthCm && initialSession.heightCm
      ? {
          length: Number(initialSession.lengthCm),
          width: Number(initialSession.widthCm),
          height: Number(initialSession.heightCm),
        }
      : undefined;

  const { paymentMode, paymentFlow } = resolveCheckoutPaymentModeAndFlow(
    initialSession,
    input.paymentMode,
  );

  const goodsAmountPaise = toPaise(initialSession.goodsAmountInr);

  let quoteLookup;
  try {
    quoteLookup = await getAuthoritativeQuoteForBooking({
      carrierCode: input.carrierCode,
      serviceType: input.serviceType,
      originPincode: pickup.pincode,
      destinationPincode: customer.pincode,
      weightKg: Number(initialSession.deadWeightKg),
      dimensionsCm,
      paymentMode,
      declaredValueInr: Number(initialSession.declaredValueInr),
      codAmountInr: paymentMode === 'COD' ? goodsAmountPaise / 100 : 0,
      shipmentType: 'PARCEL',
      userRole: 'VENDOR',
      pieceCount: initialSession.pieceCount,
      isFragile: effectiveFragile,
      isCritical: effectiveCritical,
      isOdaPincode: effectiveOda,
      deliveryVerificationMode: effectiveVerification,
      insuranceOpted: effectiveInsurance,
      registry: deps.registry,
    });
  } catch (err) {
    if (err instanceof CarrierCapabilityRejectedError) {
      throw new CheckoutError(400, err.code, err.message, {
        missingCapabilities: err.missingCapabilities as CarrierCapabilityGapDto[],
      });
    }
    throw new CheckoutError(
      400,
      'CARRIER_UNAVAILABLE',
      err instanceof Error ? err.message : 'Selected carrier service is unavailable',
    );
  }

  const { carrier, adapter, quote, pricing } = quoteLookup;
  const deliveryFeePaise = Math.round(pricing.finalPriceInr * 100);
  const splitPaise = computeFourWaySplitPaise({
    paymentFlow,
    goodsAmountPaise,
    deliveryFeePaise,
    carrierCostPaise: Math.round(pricing.carrierCostInr * 100),
    codFeePaise: Math.round(pricing.codFeeInr * 100),
    insuranceFeePaise: Math.round(pricing.insuranceFeeInr * 100),
    gstPaise: Math.round(pricing.gstInr * 100),
  });

  let pgPaymentId: string | null = null;
  let pgVendorTransferRef: string | null = null;
  let pgPlatformTransferRef: string | null = null;

  if (paymentFlow === 'PREPAID_SPLIT') {
    const totalInr = splitPaise.totalCollectedPaise / 100;
    if (input.paymentConfirmation) {
      try {
        verifyPaymentSignature({
          gatewayOrderId: input.paymentConfirmation.gatewayOrderId,
          gatewayPaymentId: input.paymentConfirmation.gatewayPaymentId,
          gatewaySignature: input.paymentConfirmation.gatewaySignature,
          amountInr: totalInr,
        });
        pgPaymentId = input.paymentConfirmation.gatewayPaymentId;
      } catch (err) {
        if (err instanceof PaymentGatewayError) {
          throw new CheckoutError(400, 'INVALID_PAYMENT_SIGNATURE', err.message);
        }
        throw err;
      }
    } else if (env.mockMode) {
      pgPaymentId = `pay_pg_${randomBytes(6).toString('hex')}`;
    } else {
      throw new CheckoutError(
        400,
        'PAYMENT_CONFIRMATION_REQUIRED',
        'Gateway payment confirmation is required for PREPAID_SPLIT checkout',
      );
    }
    pgVendorTransferRef = `trf_route_vnd_${randomBytes(6).toString('hex')}`;
    pgPlatformTransferRef = `trf_route_mca_${randomBytes(6).toString('hex')}`;
  }

  const orderNumber = generateOrderNumber();
  const tx1 = await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<LockedCheckoutSessionRow[]>`
      SELECT id, session_token, vendor_user_id, external_order_id, items_summary,
             goods_amount_inr, pickup_address_json, customer_address_json,
             dead_weight_kg, length_cm, width_cm, height_cm, piece_count,
             declared_value_inr, is_fragile, is_critical, is_oda_pincode,
             delivery_verification_mode, insurance_opted, allow_customer_option_changes,
             allow_prepaid, allow_cod, billing_mode, return_url, status, shipment_id, expires_at
      FROM partner_checkout_sessions
      WHERE session_token = ${cleanToken}
      FOR UPDATE
    `;

    if (lockedRows.length === 0) {
      throw new CheckoutError(404, 'CHECKOUT_SESSION_NOT_FOUND', 'Checkout session not found');
    }
    const locked = lockedRows[0];

    if (locked.status === 'COMPLETED' && locked.shipment_id) {
      const [existingShipment, existingSplit] = await Promise.all([
        tx.shipment.findUniqueOrThrow({
          where: { id: locked.shipment_id },
          include: { carrier: { select: { code: true, name: true } } },
        }),
        tx.partnerPaymentSplit.findUniqueOrThrow({
          where: { shipmentId: locked.shipment_id },
        }),
      ]);
      return {
        replayed: true as const,
        shipment: existingShipment,
        split: existingSplit,
        returnUrl: locked.return_url,
      };
    }

    if (locked.status === 'EXPIRED' || locked.expires_at < new Date()) {
      await tx.partnerCheckoutSession.update({
        where: { id: locked.id },
        data: { status: 'EXPIRED' },
      });
      throw new CheckoutError(410, 'CHECKOUT_SESSION_EXPIRED', 'This checkout session has expired');
    }

    if (locked.status === 'CANCELLED') {
      throw new CheckoutError(410, 'CHECKOUT_SESSION_CANCELLED', 'This checkout session was cancelled');
    }

    if (paymentFlow === 'PREPAID_SPLIT') {
      await creditWallet({
        userId: locked.vendor_user_id,
        amountInr: pricing.finalPriceInr,
        category: 'CHECKOUT_SPLIT_SETTLEMENT',
        idempotencyKey: `checkout-split-cr:${locked.id}`,
        referenceId: orderNumber,
        tx,
      });
      await debitWallet({
        userId: locked.vendor_user_id,
        amountInr: pricing.finalPriceInr,
        category: 'SHIPMENT_BOOKING',
        idempotencyKey: `checkout-split-dr:${locked.id}`,
        referenceId: orderNumber,
        tx,
      });
    } else if (paymentFlow === 'VENDOR_WALLET') {
      await debitWallet({
        userId: locked.vendor_user_id,
        amountInr: pricing.finalPriceInr,
        category: 'SHIPMENT_BOOKING',
        idempotencyKey: `checkout-wallet:${locked.id}`,
        referenceId: orderNumber,
        tx,
      });
    }

    const createdShipment = await tx.shipment.create({
      data: {
        orderNumber,
        userId: locked.vendor_user_id,
        carrierId: carrier.id,
        direction: 'FORWARD',
        serviceType: input.serviceType,
        fulfillmentMode: 'PICKUP',
        paymentMode,
        codAmount:
          paymentFlow === 'COD_SPLIT' ? fromPaise(splitPaise.totalCollectedPaise) : null,
        declaredValue: Number(locked.declared_value_inr).toFixed(2),
        originJson: pickup as unknown as Prisma.InputJsonValue,
        destJson: customer as unknown as Prisma.InputJsonValue,
        pickupAddressJson: pickup as unknown as Prisma.InputJsonValue,
        externalOrderId: locked.external_order_id,
        declaredWeightKg: Number(locked.dead_weight_kg).toFixed(3),
        dimensionsJson: dimensionsCm
          ? (dimensionsCm as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        chargeableWeightKg: quote.chargeableWeightKg.toFixed(3),
        carrierCostInr: pricing.carrierCostInr.toFixed(2),
        codFeeInr: pricing.codFeeInr.toFixed(2),
        customerPriceInr: pricing.finalPriceInr.toFixed(2),
        gstInr: pricing.gstInr.toFixed(2),
        passThroughEdd: quote.passThroughEdd,
        canonicalStatus: 'BOOKED',
        idempotencyKey: `checkout:${locked.id}`,
        bookingChannel: 'PARTNER_API',
        pieceCount: locked.piece_count,
        isFragile: effectiveFragile,
        isCritical: effectiveCritical,
        isOdaPincode: effectiveOda,
        deliveryVerificationMode: effectiveVerification,
        specialHandlingNotes: locked.items_summary,
        insuranceOpted: effectiveInsurance,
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
        shipmentId: createdShipment.id,
        canonicalStatus: 'BOOKED',
        rawCarrierStatus: 'CHECKOUT_CONFIRMED',
        location: pickup.city,
        remarks: `Hosted checkout confirmed (${paymentFlow}) for ${locked.external_order_id}`,
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    const splitStatus: PartnerSplitStatus =
      paymentFlow === 'PREPAID_SPLIT'
        ? 'SETTLED_VIA_PG_SPLIT'
        : paymentFlow === 'VENDOR_WALLET'
          ? 'SETTLED_VIA_VENDOR_WALLET'
          : 'PENDING_DELIVERY';

    const now = new Date();
    const createdSplit = await tx.partnerPaymentSplit.create({
      data: {
        shipmentId: createdShipment.id,
        vendorUserId: locked.vendor_user_id,
        carrierId: carrier.id,
        checkoutSessionId: locked.id,
        paymentFlow,
        splitStatus,
        carrierPayableStatus: 'ACCRUED',
        goodsAmountInr: fromPaise(splitPaise.goodsAmountPaise),
        deliveryFeeInr: fromPaise(splitPaise.deliveryFeePaise),
        totalCollectedInr: fromPaise(splitPaise.totalCollectedPaise),
        carrierShareInr: fromPaise(splitPaise.carrierSharePaise),
        gstReserveInr: fromPaise(splitPaise.gstReservePaise),
        mcaNetMarginInr: fromPaise(splitPaise.mcaNetMarginPaise),
        vendorNetPayableInr: fromPaise(splitPaise.vendorNetPayablePaise),
        pgPaymentId,
        pgVendorTransferRef,
        pgPlatformTransferRef,
        vendorSettledAt: paymentFlow === 'PREPAID_SPLIT' ? now : null,
      },
    });

    await tx.partnerCheckoutSession.update({
      where: { id: locked.id },
      data: {
        status: 'COMPLETED',
        shipmentId: createdShipment.id,
        completedAt: now,
      },
    });

    return {
      replayed: false as const,
      sessionId: locked.id,
      vendorUserId: locked.vendor_user_id,
      externalOrderId: locked.external_order_id,
      returnUrl: locked.return_url,
      shipment: createdShipment,
      split: createdSplit,
    };
  });

  if (tx1.replayed) {
    return serializeCompletedReceipt({
      sessionToken: cleanToken,
      externalOrderId: initialSession.externalOrderId,
      returnUrl: tx1.returnUrl,
      shipment: tx1.shipment,
      split: tx1.split,
      idempotentReplay: true,
    });
  }

  let creation;
  try {
    if (!adapter) {
      throw new Error(`No carrier adapter available for ${carrier.code}`);
    }
    creation = await adapter.createShipment({
      orderNumber: tx1.shipment.orderNumber,
      fulfillmentMode: 'PICKUP',
      paymentMode,
      codAmountInr: paymentFlow === 'COD_SPLIT' ? splitPaise.totalCollectedPaise / 100 : undefined,
      declaredValueInr: Number(initialSession.declaredValueInr),
      weightKg: quote.chargeableWeightKg,
      dimensionsCm,
      serviceType: input.serviceType,
      origin: pickup,
      destination: customer,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Carrier booking failed';
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${tx1.shipment.id}::uuid FOR UPDATE`;
      await tx.shipment.update({
        where: { id: tx1.shipment.id },
        data: { canonicalStatus: 'CANCELLED' },
      });
      await tx.partnerPaymentSplit.update({
        where: { id: tx1.split.id },
        data: {
          splitStatus: 'CANCELLED_REFUNDED',
          carrierPayableStatus: 'REVERSED',
          vendorNetPayableInr: '0.00',
        },
      });
      await tx.partnerCheckoutSession.update({
        where: { id: tx1.sessionId },
        data: {
          status: 'OPEN',
          shipmentId: null,
          completedAt: null,
        },
      });
      if (paymentFlow === 'VENDOR_WALLET') {
        await creditWallet({
          userId: tx1.vendorUserId,
          amountInr: pricing.finalPriceInr,
          category: 'BOOKING_REVERSAL',
          idempotencyKey: `checkout-reversal:${tx1.shipment.id}`,
          referenceId: tx1.shipment.id,
          tx,
        });
      }
    });

    throw new CheckoutError(
      502,
      'CARRIER_BOOKING_FAILED',
      `Carrier booking failed (${errMsg}); checkout session remains open so you may select another carrier`,
    );
  }

  const storage = deps.storage ?? createStorageAdapter();
  const { storageKey } = await generateAndStoreShippingLabel(
    {
      orderNumber: tx1.shipment.orderNumber,
      awbNumber: creation.awbNumber,
      carrierName: carrier.name,
      carrierCode: carrier.code,
      serviceType: input.serviceType,
      fulfillmentMode: 'PICKUP',
      paymentMode,
      codAmountInr:
        paymentFlow === 'COD_SPLIT' ? fromPaise(splitPaise.totalCollectedPaise) : null,
      declaredValueInr: Number(initialSession.declaredValueInr).toFixed(2),
      ewayBillNo: null,
      declaredWeightKg: Number(initialSession.deadWeightKg).toFixed(3),
      chargeableWeightKg: quote.chargeableWeightKg.toFixed(3),
      routingCode: creation.routingCode ?? null,
      origin: pickup,
      destination: customer,
      pieceCount: initialSession.pieceCount,
      isFragile: effectiveFragile,
      isCritical: effectiveCritical,
      isOdaPincode: effectiveOda,
      deliveryVerificationMode: effectiveVerification,
      specialHandlingNotes: initialSession.itemsSummary,
      insuranceOpted: effectiveInsurance,
    },
    storage,
  );

  const finalized = await prisma.$transaction(async (tx) => {
    const updated = await tx.shipment.update({
      where: { id: tx1.shipment.id },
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
        shipmentId: updated.id,
        canonicalStatus: 'LABEL_GENERATED',
        rawCarrierStatus: 'LABEL_GENERATED',
        location: pickup.city,
        remarks: `AWB ${creation.awbNumber} & 4x6 label generated`,
        eventTimestamp: new Date(),
        source: 'HUB_SCAN',
      },
    });

    return updated;
  });

  try {
    await ensureInvoiceForShipment(finalized.id, storage);
  } catch {
    // Lazy fallback supported
  }

  const vendorSplit = serializeVendorSplitStatement({
    ...tx1.split,
    shipment: {
      externalOrderId: finalized.externalOrderId,
      orderNumber: finalized.orderNumber,
      awbNumber: finalized.awbNumber,
    },
    carrier: finalized.carrier,
  });

  await emitPartnerWebhookBestEffort({
    vendorUserId: tx1.vendorUserId,
    eventType: 'shipment.booked',
    data: {
      shipmentId: finalized.id,
      externalOrderId: finalized.externalOrderId,
      orderNumber: finalized.orderNumber,
      awbNumber: finalized.awbNumber,
      carrierCode: finalized.carrier.code,
      carrierName: finalized.carrier.name,
      canonicalStatus: finalized.canonicalStatus,
      trackingUrl: `/track/${finalized.awbNumber ?? finalized.orderNumber}`,
      split: vendorSplit,
    },
  });

  return serializeCompletedReceipt({
    sessionToken: cleanToken,
    externalOrderId: tx1.externalOrderId,
    returnUrl: tx1.returnUrl,
    shipment: finalized,
    split: tx1.split,
    idempotentReplay: false,
  });
}
