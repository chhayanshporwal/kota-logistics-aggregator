import type {
  Carrier,
  CarrierConfig,
  DeliveryVerificationMode,
  RateCard,
  UserRole,
} from '@prisma/client';
import {
  DELIVERY_VERIFICATION_MODES,
  PAYMENT_MODES,
  SHIPMENT_TYPES,
  type CarrierCapabilityGapDto,
  type CarrierQuote,
  type CarrierWeightRules,
  type DimensionsCm,
  type ICarrierAdapter,
  type IneligibleCarrierDto,
  type PaymentMode,
  type RateCompareResponseDto,
  type RateComparisonFailureDto,
  type RateComparisonOptionDto,
  type RateSmartTag,
  type RateZone,
} from '@mca/shared';
import { z } from 'zod';
import { MockCarrierAdapter } from '../carriers/adapters/mock.adapter';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import {
  calculateRateCardPrice,
  computeChargeableWeight,
  resolveZone,
} from '../carriers/rateCard.service';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { getCacheRedisClient } from '../queues/redis';

const CARRIER_CONFIG_CACHE_KEY = 'mca:carriers:active:v1';
const CARRIER_CONFIG_CACHE_TTL_SEC = 600;
const RAW_RATE_CACHE_TTL_SEC = 300;

const PINCODE_REGEX = /^\d{6}$/;
const DEFAULT_CARRIER_TIMEOUT_MS = 3000;

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

export const rateCompareSchema = z
  .object({
    originPincode: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .trim()
        .regex(PINCODE_REGEX, 'Origin pincode must be a 6-digit Indian pincode')
        .optional(),
    ),
    destinationPincode: z
      .string()
      .trim()
      .regex(PINCODE_REGEX, 'Destination pincode must be a 6-digit Indian pincode'),
    weightKg: z.coerce
      .number()
      .finite()
      .positive('Weight must be greater than 0')
      .max(50000, 'Weight cannot exceed 50,000 kg'),
    lengthCm: z.coerce.number().finite().positive('Length must be > 0').max(1000).optional(),
    widthCm: z.coerce.number().finite().positive('Width must be > 0').max(1000).optional(),
    heightCm: z.coerce.number().finite().positive('Height must be > 0').max(1000).optional(),
    paymentMode: z.enum(PAYMENT_MODES),
    declaredValueInr: z.coerce
      .number()
      .finite()
      .positive('Declared value must be greater than 0')
      .max(100_000_000),
    codAmountInr: z.coerce
      .number()
      .finite()
      .positive('COD amount must be greater than 0')
      .max(100_000_000)
      .optional(),
    shipmentType: z.enum(SHIPMENT_TYPES),
    pieceCount: z.coerce.number().int().min(1).max(500).default(1),
    isFragile: z.boolean().default(false),
    isCritical: z.boolean().default(false),
    isOdaPincode: z.boolean().default(false),
    deliveryVerificationMode: z.enum(DELIVERY_VERIFICATION_MODES).default('STANDARD'),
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
  .refine((d) => !(d.paymentMode === 'PREPAID' && d.codAmountInr !== undefined), {
    message: 'codAmountInr is only allowed when paymentMode is COD',
    path: ['codAmountInr'],
  });

export type ValidatedRateCompareInput = z.infer<typeof rateCompareSchema>;

export interface DynamicPriceBreakdown {
  pricingTier: 'RETAIL' | 'VENDOR';
  baseFreightInr: number;
  fuelSurchargeInr: number;
  docketFeeInr: number;
  odaFeeInr: number;
  oversizeFeeInr: number;
  handlingSecurityFeeInr: number;
  insuranceFeeInr: number;
  insuredValueInr: number;
  liabilityCapInr: number;
  effectiveCoverageCapInr: number;
  carrierCostInr: number;
  codFeeInr: number;
  hubHandlingFeeInr: number;
  platformMarkupInr: number;
  subtotalInr: number;
  gstRatePct: number;
  gstInr: number;
  finalPriceInr: number;
}

export interface CapabilityCheckRequest {
  weightKg: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  declaredValueInr: number;
  pieceCount?: number;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  insuranceOpted?: boolean;
}

/**
 * Evaluates carrier capability flags and operational limits in-memory BEFORE
 * invoking any carrier adapter or network call.
 */
export function evaluateCarrierCapabilities(
  config: CarrierConfig,
  req: CapabilityCheckRequest,
): CarrierCapabilityGapDto[] {
  const gaps: CarrierCapabilityGapDto[] = [];

  if (req.isFragile && !config.supportsFragile) {
    gaps.push({
      code: 'FRAGILE_UNSUPPORTED',
      label: 'No Fragile Handling',
      detail: 'Carrier does not support fragile handling',
    });
  }

  if (req.isCritical && !config.supportsCriticalCargo) {
    gaps.push({
      code: 'CRITICAL_UNSUPPORTED',
      label: 'No Critical / High-Security',
      detail: 'Carrier does not support critical or high-security shipments',
    });
  }

  if (req.deliveryVerificationMode === 'OTP_VERIFIED' && !config.supportsOtpPod) {
    gaps.push({
      code: 'OTP_POD_UNSUPPORTED',
      label: 'No OTP on Delivery',
      detail: 'Carrier does not support OTP-verified delivery',
    });
  }

  if (req.deliveryVerificationMode === 'SIGNATURE_PHOTO_POD' && !config.supportsSignaturePhotoPod) {
    gaps.push({
      code: 'SIGNATURE_PHOTO_POD_UNSUPPORTED',
      label: 'No Signature + Photo POD',
      detail: 'Carrier does not support signature/photo POD',
    });
  }

  if ((req.pieceCount ?? 1) > 1 && !config.supportsMultiPiece) {
    gaps.push({
      code: 'MULTI_PIECE_UNSUPPORTED',
      label: 'No Multi-Piece',
      detail: 'Carrier supports single-piece parcels only',
    });
  }

  if (req.isOdaPincode && !config.supportsOda) {
    gaps.push({
      code: 'ODA_UNSUPPORTED',
      label: 'No ODA Serviceability',
      detail: 'Carrier does not cover Out-of-Delivery-Area (ODA) pincodes',
    });
  }

  const maxSideCm = Math.max(req.lengthCm ?? 0, req.widthCm ?? 0, req.heightCm ?? 0);
  const oversizeThresholdCm = config.oversizeThresholdCm ?? 120;
  if (maxSideCm > oversizeThresholdCm && !config.supportsOversize) {
    gaps.push({
      code: 'OVERSIZE_UNSUPPORTED',
      label: 'Exceeds Dimension Limit',
      detail: `Longest side (${maxSideCm} cm) exceeds ${oversizeThresholdCm} cm cap`,
    });
  }

  if (config.maxWeightKg !== null && config.maxWeightKg !== undefined) {
    const maxW = Number(config.maxWeightKg);
    if (req.weightKg > maxW) {
      gaps.push({
        code: 'MAX_WEIGHT_EXCEEDED',
        label: `Max Weight ${maxW} kg`,
        detail: `Weight (${req.weightKg} kg) exceeds carrier limit (${maxW} kg)`,
      });
    }
  }

  if (req.insuranceOpted) {
    if (!config.insuranceAvailable) {
      gaps.push({
        code: 'INSURANCE_UNAVAILABLE',
        label: 'No Carrier Insurance (FOV)',
        detail: 'Carrier does not offer optional FOV freight insurance',
      });
    } else if (req.declaredValueInr > Number(config.maxInsuredValueInr)) {
      const cap = Number(config.maxInsuredValueInr);
      gaps.push({
        code: 'INSURANCE_LIMIT_EXCEEDED',
        label: `FOV Cap ₹${cap.toLocaleString('en-IN')}`,
        detail: `Declared value (₹${req.declaredValueInr}) exceeds max FOV insured cap (₹${cap})`,
      });
    }
  }

  return gaps;
}

/**
 * Computes customer-facing pricing from a carrier quote and live `carrier_configs`
 * strictly in integer paise to prevent IEEE-754 rounding drift.
 */
export function computeDynamicCarrierPricing(
  quote: Pick<CarrierQuote, 'baseFreightInr' | 'fuelSurchargeInr'>,
  config: CarrierConfig,
  params: {
    userRole?: UserRole;
    paymentMode: PaymentMode;
    codAmountInr: number;
    gstRatePct?: number;
    declaredValueInr?: number;
    dimensionsCm?: DimensionsCm;
    isFragile?: boolean;
    isCritical?: boolean;
    isOdaPincode?: boolean;
    deliveryVerificationMode?: DeliveryVerificationMode;
    insuranceOpted?: boolean;
  },
): DynamicPriceBreakdown {
  const pricingTier = params.userRole === 'VENDOR' ? 'VENDOR' : 'RETAIL';
  const gstRatePct = params.gstRatePct ?? env.gstRatePct;

  const baseFreightPaise = Math.round(quote.baseFreightInr * 100);
  const configFuelPct = Number(config.fuelSurchargePct ?? 0);
  const fuelSurchargePaise =
    configFuelPct > 0
      ? Math.round((baseFreightPaise * Math.round(configFuelPct * 100)) / 10000)
      : Math.round(quote.fuelSurchargeInr * 100);

  const docketFeePaise = Math.round(Number(config.docketFeeInr ?? 0) * 100);
  const odaFeePaise = params.isOdaPincode
    ? Math.round(Number(config.odaSurchargeInr ?? 0) * 100)
    : 0;

  const maxSideCm = params.dimensionsCm
    ? Math.max(params.dimensionsCm.length, params.dimensionsCm.width, params.dimensionsCm.height)
    : 0;
  const oversizeThresholdCm = config.oversizeThresholdCm ?? 120;
  const oversizeFeePaise =
    maxSideCm > oversizeThresholdCm ? Math.round(Number(config.oversizeFeeInr ?? 0) * 100) : 0;

  const fragileFeePaise = params.isFragile
    ? Math.round(Number(config.fragileHandlingFeeInr ?? 0) * 100)
    : 0;
  const criticalSecurityFeePaise = params.isCritical
    ? Math.round(Number(config.criticalSecurityFeeInr ?? 0) * 100)
    : 0;
  const otpPodFeePaise =
    params.deliveryVerificationMode === 'OTP_VERIFIED'
      ? Math.round(Number(config.otpPodFeeInr ?? 0) * 100)
      : 0;
  const handlingSecurityFeePaise = fragileFeePaise + criticalSecurityFeePaise + otpPodFeePaise;

  let insuredValuePaise = 0;
  let insuranceFeePaise = 0;
  if (params.insuranceOpted && config.insuranceAvailable) {
    const declaredPaise = Math.round((params.declaredValueInr ?? 0) * 100);
    const maxCapPaise = Math.round(Number(config.maxInsuredValueInr ?? 0) * 100);
    insuredValuePaise = Math.min(declaredPaise, maxCapPaise);
    const rateBps = Math.round(Number(config.insuranceRatePct ?? 0) * 100);
    const minFeePaise = Math.round(Number(config.insuranceMinFeeInr ?? 0) * 100);
    insuranceFeePaise = Math.max(minFeePaise, Math.round((insuredValuePaise * rateBps) / 10000));
  }

  const carrierFreightPaise = baseFreightPaise + fuelSurchargePaise;
  const carrierCostPaise = carrierFreightPaise + docketFeePaise + odaFeePaise + oversizeFeePaise;

  let codFeePaise = 0;
  if (params.paymentMode === 'COD') {
    const codBasisPaise = Math.round(params.codAmountInr * 100);
    const codFeeBps = Math.round(Number(config.codFeePct) * 100);
    const codPctPaise = Math.round((codBasisPaise * codFeeBps) / 10000);
    const codMinPaise = Math.round(Number(config.codFeeMin) * 100);
    codFeePaise = Math.max(codMinPaise, codPctPaise);
  }

  const hubHandlingFeePaise = Math.round(Number(config.hubHandlingFee) * 100);
  const tierMarkup = pricingTier === 'VENDOR' ? Number(config.vendorMarkup) : Number(config.retailMarkup);
  const platformMarkupPaise =
    config.markupType === 'FLAT'
      ? Math.round(tierMarkup * 100)
      : Math.round((carrierFreightPaise * Math.round(tierMarkup * 100)) / 10000);

  const subtotalPaise =
    carrierCostPaise +
    codFeePaise +
    hubHandlingFeePaise +
    handlingSecurityFeePaise +
    insuranceFeePaise +
    platformMarkupPaise;
  const gstBps = Math.round(gstRatePct * 100);
  const gstPaise = Math.round((subtotalPaise * gstBps) / 10000);
  const finalPricePaise = subtotalPaise + gstPaise;

  const liabilityCapPaise = Math.round(Number(config.liabilityCapInr ?? 0) * 100);
  const effectiveCoverageCapPaise =
    params.insuranceOpted && config.insuranceAvailable && insuredValuePaise > 0
      ? insuredValuePaise
      : liabilityCapPaise;

  return {
    pricingTier,
    baseFreightInr: baseFreightPaise / 100,
    fuelSurchargeInr: fuelSurchargePaise / 100,
    docketFeeInr: docketFeePaise / 100,
    odaFeeInr: odaFeePaise / 100,
    oversizeFeeInr: oversizeFeePaise / 100,
    handlingSecurityFeeInr: handlingSecurityFeePaise / 100,
    insuranceFeeInr: insuranceFeePaise / 100,
    insuredValueInr: insuredValuePaise / 100,
    liabilityCapInr: liabilityCapPaise / 100,
    effectiveCoverageCapInr: effectiveCoverageCapPaise / 100,
    carrierCostInr: carrierCostPaise / 100,
    codFeeInr: codFeePaise / 100,
    hubHandlingFeeInr: hubHandlingFeePaise / 100,
    platformMarkupInr: platformMarkupPaise / 100,
    subtotalInr: subtotalPaise / 100,
    gstRatePct,
    gstInr: gstPaise / 100,
    finalPriceInr: finalPricePaise / 100,
  };
}

/** Wraps a carrier call with a hard timeout and always clears its timer on settlement. */
export async function withCarrierTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  carrierCode: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${carrierCode} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** Deterministic YYYY-MM-DD estimated delivery date adding business days (Mon-Sat, skipping Sundays). */
export function addBusinessDaysIso(startDate: Date, businessDays: number): string {
  const date = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()));
  let remaining = Math.max(0, Math.round(businessDays));
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (date.getUTCDay() !== 0) {
      remaining -= 1;
    }
  }
  return date.toISOString().slice(0, 10);
}

export type CarrierWithConfig = Carrier & {
  config: CarrierConfig | null;
};

export type CarrierWithConfigAndCards = CarrierWithConfig & {
  rateCards: RateCard[];
};

export function buildWeightRules(carrier: CarrierWithConfig): CarrierWeightRules {
  const cfg = carrier.config!;
  return {
    volumetricDivisor: cfg.volumetricDivisor,
    minWeightKg: Number(cfg.minWeightKg),
    weightSlabKg: Number(cfg.weightSlabKg),
    segment: carrier.segment,
  };
}

function getRateCardQuotes(
  carrier: CarrierWithConfigAndCards,
  zone: RateZone,
  weightKg: number,
  dimensionsCm: DimensionsCm | undefined,
  paymentMode: PaymentMode,
): { quotes: CarrierQuote[]; unserviceableReason?: string } {
  if (paymentMode === 'COD' && carrier.segment === 'INTL') {
    return { quotes: [], unserviceableReason: 'COD not supported on INTL segment' };
  }

  const matchingCards = carrier.rateCards.filter((rc) => rc.zone === zone);
  if (matchingCards.length === 0) {
    return { quotes: [], unserviceableReason: `No rate card configured for zone ${zone}` };
  }

  const rules = buildWeightRules(carrier);
  const chargeableWeightKg = computeChargeableWeight(weightKg, dimensionsCm, rules);

  const quotes: CarrierQuote[] = matchingCards.map((card) => {
    const price = calculateRateCardPrice(
      {
        baseWeightKg: Number(card.baseWeightKg),
        baseRateInr: Number(card.baseRateInr),
        addlSlabRateInr: Number(card.addlSlabRateInr),
        fuelSurchargePct: Number(card.fuelSurchargePct),
      },
      chargeableWeightKg,
      rules.weightSlabKg,
    );

    return {
      carrierCode: carrier.code,
      serviceType: card.serviceType,
      serviceName: `${carrier.name} ${card.serviceType === 'AIR' ? 'Air Express' : 'Surface'}`,
      zone,
      chargeableWeightKg,
      ...price,
      eddMinDays: card.eddMinDays,
      eddMaxDays: card.eddMaxDays,
      passThroughEdd: `${card.eddMinDays}-${card.eddMaxDays} business days`,
    };
  });

  return { quotes };
}

export function resolveCarrierAdapter(
  carrier: CarrierWithConfig,
  registry?: CarrierRegistry,
): ICarrierAdapter | null {
  if (registry?.has(carrier.code)) {
    return registry.get(carrier.code);
  }
  if (!env.mockMode) {
    return null;
  }
  return new MockCarrierAdapter({
    carrierCode: carrier.code,
    segment: carrier.segment,
    rules: buildWeightRules(carrier),
  });
}

async function readRedisJson<T>(key: string): Promise<T | null> {
  try {
    const client = getCacheRedisClient();
    if (client.status === 'wait') {
      await client.connect();
    }
    const raw = await client.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

async function writeRedisJson(key: string, payload: unknown, ttlSec: number): Promise<void> {
  try {
    const client = getCacheRedisClient();
    if (client.status === 'wait') {
      await client.connect();
    }
    await client.set(key, JSON.stringify(payload), 'EX', ttlSec);
  } catch {
    // Fail-open cache write
  }
}

export async function invalidateActiveCarriersCache(): Promise<void> {
  try {
    const client = getCacheRedisClient();
    if (client.status === 'wait') {
      await client.connect();
    }
    await client.del(CARRIER_CONFIG_CACHE_KEY);
  } catch {
    // Fail-open cache invalidation
  }
}

export async function getActiveCarriersWithConfig(): Promise<CarrierWithConfigAndCards[]> {
  const cached = await readRedisJson<CarrierWithConfigAndCards[]>(CARRIER_CONFIG_CACHE_KEY);
  if (cached && Array.isArray(cached) && cached.length > 0) {
    return cached;
  }

  const carriers = await prisma.carrier.findMany({
    where: { isActive: true },
    include: { config: true, rateCards: true },
    orderBy: { name: 'asc' },
  });

  await writeRedisJson(CARRIER_CONFIG_CACHE_KEY, carriers, CARRIER_CONFIG_CACHE_TTL_SEC);
  return carriers;
}

async function fetchCarrierQuotes(
  carrier: CarrierWithConfigAndCards,
  input: {
    originPincode: string;
    destinationPincode: string;
    zone: RateZone;
    weightKg: number;
    dimensionsCm?: DimensionsCm;
    paymentMode: PaymentMode;
    declaredValueInr: number;
    shipmentType: ValidatedRateCompareInput['shipmentType'];
  },
  options: { registry?: CarrierRegistry; timeoutMs: number },
): Promise<{
  source: 'API' | 'RATE_CARD';
  quotes: CarrierQuote[];
  warning?: string;
  skippedReason?: string;
}> {
  if (carrier.integrationMode === 'RATE_CARD') {
    const res = getRateCardQuotes(
      carrier,
      input.zone,
      input.weightKg,
      input.dimensionsCm,
      input.paymentMode,
    );
    return {
      source: 'RATE_CARD',
      quotes: res.quotes,
      skippedReason: res.quotes.length === 0 ? res.unserviceableReason : undefined,
    };
  }

  const rules = buildWeightRules(carrier);
  const chargeableWeightKg = computeChargeableWeight(input.weightKg, input.dimensionsCm, rules);
  const rawRateCacheKey = `mca:rate:raw:v1:${carrier.code}:${input.originPincode}:${input.destinationPincode}:${chargeableWeightKg.toFixed(3)}:${input.paymentMode}:${input.shipmentType}`;

  if (!options.registry) {
    const cachedRaw = await readRedisJson<{
      source: 'API' | 'RATE_CARD';
      quotes: CarrierQuote[];
      warning?: string;
      skippedReason?: string;
    }>(rawRateCacheKey);
    if (cachedRaw) {
      return cachedRaw;
    }
  }

  const adapter = resolveCarrierAdapter(carrier, options.registry);
  if (!adapter) {
    if (carrier.integrationMode === 'HYBRID') {
      const fallback = getRateCardQuotes(
        carrier,
        input.zone,
        input.weightKg,
        input.dimensionsCm,
        input.paymentMode,
      );
      return {
        source: 'RATE_CARD',
        quotes: fallback.quotes,
        warning:
          fallback.quotes.length > 0
            ? `${carrier.code}: Live adapter unavailable; served via fallback rate card`
            : undefined,
        skippedReason:
          fallback.quotes.length === 0
            ? fallback.unserviceableReason ?? 'No live adapter registered'
            : undefined,
      };
    }
    return { source: 'API', quotes: [], skippedReason: 'No live adapter registered' };
  }

  try {
    const apiResult = await withCarrierTimeout(
      (async () => {
        const svc = await adapter.checkServiceability(
          input.originPincode,
          input.destinationPincode,
          input.paymentMode,
        );
        if (!svc.serviceable) {
          return {
            serviceable: false as const,
            reason: svc.reason || 'Route not serviceable',
            quotes: [] as CarrierQuote[],
          };
        }
        const quotes = await adapter.getRates({
          originPin: input.originPincode,
          destPin: input.destinationPincode,
          deadWeightKg: input.weightKg,
          dimensionsCm: input.dimensionsCm,
          paymentMode: input.paymentMode,
          declaredValueInr: input.declaredValueInr,
          shipmentType: input.shipmentType,
        });
        return { serviceable: true as const, quotes };
      })(),
      options.timeoutMs,
      carrier.code,
    );

    if (!apiResult.serviceable) {
      return { source: 'API', quotes: [], skippedReason: apiResult.reason };
    }

    if (apiResult.quotes.length > 0) {
      const successPayload = { source: 'API' as const, quotes: apiResult.quotes };
      if (!options.registry) {
        await writeRedisJson(rawRateCacheKey, successPayload, RAW_RATE_CACHE_TTL_SEC);
      }
      return successPayload;
    }

    if (carrier.integrationMode === 'HYBRID') {
      const fallback = getRateCardQuotes(
        carrier,
        input.zone,
        input.weightKg,
        input.dimensionsCm,
        input.paymentMode,
      );
      return {
        source: 'RATE_CARD',
        quotes: fallback.quotes,
        warning:
          fallback.quotes.length > 0
            ? `${carrier.code}: Adapter returned no quotes; served via fallback rate card`
            : undefined,
        skippedReason:
          fallback.quotes.length === 0
            ? fallback.unserviceableReason ?? 'No quotes returned'
            : undefined,
      };
    }

    return { source: 'API', quotes: [], skippedReason: 'No quotes returned by carrier' };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Carrier API request failed';
    if (carrier.integrationMode === 'HYBRID') {
      const fallback = getRateCardQuotes(
        carrier,
        input.zone,
        input.weightKg,
        input.dimensionsCm,
        input.paymentMode,
      );
      if (fallback.quotes.length > 0) {
        return {
          source: 'RATE_CARD',
          quotes: fallback.quotes,
          warning: `${carrier.code}: ${reason}; served via fallback rate card`,
        };
      }
      return {
        source: 'RATE_CARD',
        quotes: [],
        skippedReason: `${reason}; ${fallback.unserviceableReason ?? 'no fallback rate card'}`,
      };
    }
    return { source: 'API', quotes: [], skippedReason: reason };
  }
}

const DELIVERED_STATUSES = ['DELIVERED'] as const;
const FAILED_DELIVERY_STATUSES = [
  'RTO_INITIATED',
  'RTO_IN_TRANSIT',
  'RTO_RECEIVED_AT_HUB',
  'RTO_DELIVERED_TO_VENDOR',
  'LOST_OR_DAMAGED',
] as const;

async function fetchCarrierDeliverySuccessRates(carrierIds: string[]): Promise<Map<string, number>> {
  const rates = new Map<string, number>();
  if (carrierIds.length === 0) return rates;

  const grouped = await prisma.shipment.groupBy({
    by: ['carrierId', 'canonicalStatus'],
    where: {
      carrierId: { in: carrierIds },
      canonicalStatus: { in: [...DELIVERED_STATUSES, ...FAILED_DELIVERY_STATUSES] },
    },
    _count: { _all: true },
  });

  const totals = new Map<string, { delivered: number; total: number }>();
  for (const row of grouped) {
    const bucket = totals.get(row.carrierId) ?? { delivered: 0, total: 0 };
    bucket.total += row._count._all;
    if (row.canonicalStatus === 'DELIVERED') {
      bucket.delivered += row._count._all;
    }
    totals.set(row.carrierId, bucket);
  }

  for (const [carrierId, counts] of totals.entries()) {
    if (counts.total > 0) {
      rates.set(carrierId, counts.delivered / counts.total);
    }
  }
  return rates;
}

function assignSmartTags(
  options: RateComparisonOptionDto[],
  successRates: Map<string, number>,
): void {
  if (options.length === 0) return;

  const prices = options.map((o) => o.finalPriceInr);
  const edds = options.map((o) => o.eddMaxDays);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const minEdd = Math.min(...edds);
  const maxEdd = Math.max(...edds);

  for (const option of options) {
    const priceScore =
      maxPrice === minPrice ? 1 : 1 - (option.finalPriceInr - minPrice) / (maxPrice - minPrice);
    const eddScore = maxEdd === minEdd ? 1 : 1 - (option.eddMaxDays - minEdd) / (maxEdd - minEdd);
    const deliveryRate = successRates.get(option.carrierId) ?? 1.0;

    option.recommendedScore = Number(
      ((0.5 * priceScore + 0.3 * eddScore + 0.2 * deliveryRate) * 100).toFixed(2),
    );
  }

  const cheapest = [...options].sort(
    (a, b) =>
      a.finalPriceInr - b.finalPriceInr ||
      a.eddMaxDays - b.eddMaxDays ||
      a.carrierCode.localeCompare(b.carrierCode),
  )[0];

  const fastest = [...options].sort(
    (a, b) =>
      a.eddMinDays - b.eddMinDays ||
      a.eddMaxDays - b.eddMaxDays ||
      a.finalPriceInr - b.finalPriceInr ||
      a.carrierCode.localeCompare(b.carrierCode),
  )[0];

  const recommended = [...options].sort(
    (a, b) =>
      b.recommendedScore - a.recommendedScore ||
      a.finalPriceInr - b.finalPriceInr ||
      a.carrierCode.localeCompare(b.carrierCode),
  )[0];

  const tagMap = new Map<RateComparisonOptionDto, Set<RateSmartTag>>();
  for (const o of options) tagMap.set(o, new Set());
  tagMap.get(cheapest)?.add('CHEAPEST');
  tagMap.get(fastest)?.add('FASTEST');
  tagMap.get(recommended)?.add('RECOMMENDED');

  for (const o of options) {
    o.tags = Array.from(tagMap.get(o)!);
  }
}

export interface CompareRatesOptions {
  userRole?: UserRole;
  registry?: CarrierRegistry;
  timeoutMs?: number;
  now?: Date;
}

/**
 * Evaluates all active carriers in parallel (`Promise.allSettled` with a hard per-carrier timeout),
 * applies dynamic pricing from PostgreSQL `carrier_configs`, and tags CHEAPEST / FASTEST / RECOMMENDED.
 */
export async function compareRates(
  rawInput: z.input<typeof rateCompareSchema>,
  opts: CompareRatesOptions = {},
): Promise<RateCompareResponseDto> {
  const input = rateCompareSchema.parse(rawInput);
  const originPincode = input.originPincode ?? env.kotaHubPincode;
  const destinationPincode = input.destinationPincode;
  const zone = resolveZone(originPincode, destinationPincode);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_CARRIER_TIMEOUT_MS;
  const now = opts.now ?? new Date();
  const effectiveCodAmountInr =
    input.paymentMode === 'COD'
      ? (input.codAmountInr ?? input.declaredValueInr)
      : 0;

  const dimensionsCm: DimensionsCm | undefined =
    input.lengthCm !== undefined &&
    input.widthCm !== undefined &&
    input.heightCm !== undefined
      ? {
          length: input.lengthCm,
          width: input.widthCm,
          height: input.heightCm,
        }
      : undefined;

  const carriers = await getActiveCarriersWithConfig();
  const activeWithConfig = carriers.filter((c) => c.config !== null);

  const eligibleCarriers: CarrierWithConfigAndCards[] = [];
  const ineligibleCarriers: IneligibleCarrierDto[] = [];

  for (const carrier of activeWithConfig) {
    const gaps = evaluateCarrierCapabilities(carrier.config!, input);
    if (gaps.length > 0) {
      ineligibleCarriers.push({
        carrierId: carrier.id,
        carrierCode: carrier.code,
        carrierName: carrier.name,
        segment: carrier.segment,
        missingCapabilities: gaps,
      });
    } else {
      eligibleCarriers.push(carrier);
    }
  }

  ineligibleCarriers.sort(
    (a, b) =>
      a.missingCapabilities.length - b.missingCapabilities.length ||
      a.carrierName.localeCompare(b.carrierName),
  );

  const settled = await Promise.allSettled(
    eligibleCarriers.map((carrier) =>
      fetchCarrierQuotes(
        carrier,
        {
          originPincode,
          destinationPincode,
          zone,
          weightKg: input.weightKg,
          dimensionsCm,
          paymentMode: input.paymentMode,
          declaredValueInr: input.declaredValueInr,
          shipmentType: input.shipmentType,
        },
        { registry: opts.registry, timeoutMs },
      ),
    ),
  );

  const options: RateComparisonOptionDto[] = [];
  const skippedCarriers: RateComparisonFailureDto[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < eligibleCarriers.length; i++) {
    const carrier = eligibleCarriers[i];
    const result = settled[i];

    if (result.status === 'rejected') {
      const reason =
        result.reason instanceof Error ? result.reason.message : 'Unexpected carrier failure';
      skippedCarriers.push({ carrierCode: carrier.code, carrierName: carrier.name, reason });
      warnings.push(`${carrier.code}: ${reason}`);
      continue;
    }

    const { source, quotes, warning, skippedReason } = result.value;
    if (warning) warnings.push(warning);
    if (skippedReason || quotes.length === 0) {
      const reason = skippedReason ?? 'No quotes available';
      skippedCarriers.push({ carrierCode: carrier.code, carrierName: carrier.name, reason });
      warnings.push(`${carrier.code}: ${reason}`);
      continue;
    }

    const cfg = carrier.config!;
    for (const quote of quotes) {
      const pricing = computeDynamicCarrierPricing(quote, cfg, {
        userRole: opts.userRole,
        paymentMode: input.paymentMode,
        codAmountInr: effectiveCodAmountInr,
        declaredValueInr: input.declaredValueInr,
        dimensionsCm,
        isFragile: input.isFragile,
        isCritical: input.isCritical,
        isOdaPincode: input.isOdaPincode,
        deliveryVerificationMode: input.deliveryVerificationMode,
        insuranceOpted: input.insuranceOpted,
      });

      options.push({
        carrierId: carrier.id,
        carrierCode: carrier.code,
        carrierName: carrier.name,
        segment: carrier.segment,
        integrationMode: carrier.integrationMode,
        source,
        serviceType: quote.serviceType,
        serviceName: quote.serviceName,
        zone: quote.zone,
        chargeableWeightKg: quote.chargeableWeightKg,
        baseFreightInr: pricing.baseFreightInr,
        fuelSurchargeInr: pricing.fuelSurchargeInr,
        docketFeeInr: pricing.docketFeeInr,
        odaFeeInr: pricing.odaFeeInr,
        oversizeFeeInr: pricing.oversizeFeeInr,
        handlingSecurityFeeInr: pricing.handlingSecurityFeeInr,
        insuranceFeeInr: pricing.insuranceFeeInr,
        insuredValueInr: pricing.insuredValueInr,
        liabilityCapInr: pricing.liabilityCapInr,
        effectiveCoverageCapInr: pricing.effectiveCoverageCapInr,
        insuranceAvailable: cfg.insuranceAvailable,
        supportsFragile: cfg.supportsFragile,
        supportsCriticalCargo: cfg.supportsCriticalCargo,
        supportsOtpPod: cfg.supportsOtpPod,
        supportsSignaturePhotoPod: cfg.supportsSignaturePhotoPod,
        supportsMultiPiece: cfg.supportsMultiPiece,
        carrierCostInr: pricing.carrierCostInr,
        codFeeInr: pricing.codFeeInr,
        hubHandlingFeeInr: pricing.hubHandlingFeeInr,
        platformMarkupInr: pricing.platformMarkupInr,
        subtotalInr: pricing.subtotalInr,
        gstRatePct: pricing.gstRatePct,
        gstInr: pricing.gstInr,
        finalPriceInr: pricing.finalPriceInr,
        eddMinDays: quote.eddMinDays,
        eddMaxDays: quote.eddMaxDays,
        passThroughEdd: quote.passThroughEdd,
        estimatedDeliveryDate: addBusinessDaysIso(now, quote.eddMaxDays),
        tags: [],
        recommendedScore: 0,
      });
    }
  }

  const successRates = await fetchCarrierDeliverySuccessRates(eligibleCarriers.map((c) => c.id));
  assignSmartTags(options, successRates);

  options.sort(
    (a, b) =>
      a.finalPriceInr - b.finalPriceInr ||
      a.eddMaxDays - b.eddMaxDays ||
      a.carrierCode.localeCompare(b.carrierCode) ||
      a.serviceType.localeCompare(b.serviceType),
  );

  return {
    pricingTier: opts.userRole === 'VENDOR' ? 'VENDOR' : 'RETAIL',
    originPincode,
    destinationPincode,
    zone,
    options,
    ineligibleCarriers,
    eligibleCount: options.length,
    ineligibleCount: ineligibleCarriers.length,
    skippedCarriers,
    warnings,
  };
}

export interface BookingQuoteLookupResult {
  carrier: CarrierWithConfigAndCards;
  adapter: ICarrierAdapter | null;
  quote: CarrierQuote;
  pricing: DynamicPriceBreakdown;
}

export class CarrierCapabilityRejectedError extends Error {
  public readonly statusCode = 400;
  public readonly code = 'CARRIER_CAPABILITY_UNSUPPORTED';
  public readonly missingCapabilities: CarrierCapabilityGapDto[];

  constructor(carrierCode: string, missingCapabilities: CarrierCapabilityGapDto[]) {
    super(
      `${carrierCode} does not support selected shipment requirements: ${missingCapabilities
        .map((c) => c.label)
        .join(', ')}`,
    );
    this.missingCapabilities = missingCapabilities;
  }
}

/**
 * Resolves a single active carrier + serviceType quote and server-side dynamic pricing
 * for shipment booking, reusing the exact rate-comparison engine rules.
 */
export async function getAuthoritativeQuoteForBooking(params: {
  carrierCode: string;
  serviceType: CarrierQuote['serviceType'];
  originPincode: string;
  destinationPincode: string;
  weightKg: number;
  dimensionsCm?: DimensionsCm;
  paymentMode: PaymentMode;
  declaredValueInr: number;
  codAmountInr: number;
  shipmentType: ValidatedRateCompareInput['shipmentType'];
  userRole: UserRole;
  pieceCount?: number;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  insuranceOpted?: boolean;
  registry?: CarrierRegistry;
  timeoutMs?: number;
}): Promise<BookingQuoteLookupResult> {
  const code = params.carrierCode.trim().toUpperCase();
  const carrier = await prisma.carrier.findUnique({
    where: { code },
    include: { config: true, rateCards: true },
  });

  if (!carrier || !carrier.isActive || !carrier.config) {
    throw new Error(`Carrier ${code} is not active or configured`);
  }

  const missing = evaluateCarrierCapabilities(carrier.config, {
    weightKg: params.weightKg,
    lengthCm: params.dimensionsCm?.length,
    widthCm: params.dimensionsCm?.width,
    heightCm: params.dimensionsCm?.height,
    declaredValueInr: params.declaredValueInr,
    pieceCount: params.pieceCount,
    isFragile: params.isFragile,
    isCritical: params.isCritical,
    isOdaPincode: params.isOdaPincode,
    deliveryVerificationMode: params.deliveryVerificationMode,
    insuranceOpted: params.insuranceOpted,
  });

  if (missing.length > 0) {
    throw new CarrierCapabilityRejectedError(carrier.code, missing);
  }

  const zone = resolveZone(params.originPincode, params.destinationPincode);
  const res = await fetchCarrierQuotes(
    carrier,
    {
      originPincode: params.originPincode,
      destinationPincode: params.destinationPincode,
      zone,
      weightKg: params.weightKg,
      dimensionsCm: params.dimensionsCm,
      paymentMode: params.paymentMode,
      declaredValueInr: params.declaredValueInr,
      shipmentType: params.shipmentType,
    },
    {
      registry: params.registry,
      timeoutMs: params.timeoutMs ?? DEFAULT_CARRIER_TIMEOUT_MS,
    },
  );

  if (res.skippedReason || res.quotes.length === 0) {
    throw new Error(res.skippedReason || `Carrier ${code} is not serviceable for this route`);
  }

  const quote = res.quotes.find((q) => q.serviceType === params.serviceType);
  if (!quote) {
    throw new Error(
      `Service type ${params.serviceType} is unavailable for carrier ${code} on this route`,
    );
  }

  const pricing = computeDynamicCarrierPricing(quote, carrier.config, {
    userRole: params.userRole,
    paymentMode: params.paymentMode,
    codAmountInr: params.codAmountInr,
    declaredValueInr: params.declaredValueInr,
    dimensionsCm: params.dimensionsCm,
    isFragile: params.isFragile,
    isCritical: params.isCritical,
    isOdaPincode: params.isOdaPincode,
    deliveryVerificationMode: params.deliveryVerificationMode,
    insuranceOpted: params.insuranceOpted,
  });

  return {
    carrier,
    adapter: resolveCarrierAdapter(carrier, params.registry),
    quote,
    pricing,
  };
}

/**
 * Recomputes a carrier quote + dynamic customer pricing for an existing shipment
 * (e.g., hub actual weight discrepancy recalculation), reusing the exact rate engine.
 */
export async function quoteCarrierServiceForShipment(params: {
  carrier: CarrierWithConfigAndCards;
  serviceType: CarrierQuote['serviceType'];
  originPincode: string;
  destinationPincode: string;
  weightKg: number;
  dimensionsCm?: DimensionsCm;
  paymentMode: PaymentMode;
  declaredValueInr: number;
  codAmountInr: number;
  shipmentType?: ValidatedRateCompareInput['shipmentType'];
  userRole: UserRole;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  insuranceOpted?: boolean;
  registry?: CarrierRegistry;
  timeoutMs?: number;
}): Promise<{ quote: CarrierQuote; pricing: DynamicPriceBreakdown }> {
  const zone = resolveZone(params.originPincode, params.destinationPincode);
  const shipmentType =
    params.shipmentType ?? (params.carrier.segment === 'B2B' ? 'B2B_FREIGHT' : 'PARCEL');

  const res = await fetchCarrierQuotes(
    params.carrier,
    {
      originPincode: params.originPincode,
      destinationPincode: params.destinationPincode,
      zone,
      weightKg: params.weightKg,
      dimensionsCm: params.dimensionsCm,
      paymentMode: params.paymentMode,
      declaredValueInr: params.declaredValueInr,
      shipmentType,
    },
    {
      registry: params.registry,
      timeoutMs: params.timeoutMs ?? DEFAULT_CARRIER_TIMEOUT_MS,
    },
  );

  const quote = res.quotes.find((q) => q.serviceType === params.serviceType);
  if (!quote) {
    throw new Error(
      res.skippedReason ||
        `Unable to recompute quote for ${params.carrier.code} (${params.serviceType})`,
    );
  }

  const pricing = computeDynamicCarrierPricing(quote, params.carrier.config!, {
    userRole: params.userRole,
    paymentMode: params.paymentMode,
    codAmountInr: params.codAmountInr,
    declaredValueInr: params.declaredValueInr,
    dimensionsCm: params.dimensionsCm,
    isFragile: params.isFragile,
    isCritical: params.isCritical,
    isOdaPincode: params.isOdaPincode,
    deliveryVerificationMode: params.deliveryVerificationMode,
    insuranceOpted: params.insuranceOpted,
  });

  return { quote, pricing };
}
