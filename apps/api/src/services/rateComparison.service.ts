import type { Carrier, CarrierConfig, RateCard, UserRole } from '@prisma/client';
import {
  PAYMENT_MODES,
  SHIPMENT_TYPES,
  type CarrierQuote,
  type CarrierWeightRules,
  type DimensionsCm,
  type ICarrierAdapter,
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
  carrierCostInr: number;
  codFeeInr: number;
  hubHandlingFeeInr: number;
  platformMarkupInr: number;
  subtotalInr: number;
  gstRatePct: number;
  gstInr: number;
  finalPriceInr: number;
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
  },
): DynamicPriceBreakdown {
  const pricingTier = params.userRole === 'VENDOR' ? 'VENDOR' : 'RETAIL';
  const gstRatePct = params.gstRatePct ?? env.gstRatePct;

  const baseFreightPaise = Math.round(quote.baseFreightInr * 100);
  const fuelSurchargePaise = Math.round(quote.fuelSurchargeInr * 100);
  const carrierCostPaise = baseFreightPaise + fuelSurchargePaise;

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
      : Math.round((carrierCostPaise * Math.round(tierMarkup * 100)) / 10000);

  const subtotalPaise = carrierCostPaise + codFeePaise + hubHandlingFeePaise + platformMarkupPaise;
  const gstBps = Math.round(gstRatePct * 100);
  const gstPaise = Math.round((subtotalPaise * gstBps) / 10000);
  const finalPricePaise = subtotalPaise + gstPaise;

  return {
    pricingTier,
    baseFreightInr: baseFreightPaise / 100,
    fuelSurchargeInr: fuelSurchargePaise / 100,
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
      return { source: 'API', quotes: apiResult.quotes };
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
  rawInput: ValidatedRateCompareInput,
  opts: CompareRatesOptions = {},
): Promise<RateCompareResponseDto> {
  const originPincode = rawInput.originPincode ?? env.kotaHubPincode;
  const destinationPincode = rawInput.destinationPincode;
  const zone = resolveZone(originPincode, destinationPincode);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_CARRIER_TIMEOUT_MS;
  const now = opts.now ?? new Date();
  const effectiveCodAmountInr =
    rawInput.paymentMode === 'COD'
      ? (rawInput.codAmountInr ?? rawInput.declaredValueInr)
      : 0;

  const dimensionsCm: DimensionsCm | undefined =
    rawInput.lengthCm !== undefined &&
    rawInput.widthCm !== undefined &&
    rawInput.heightCm !== undefined
      ? {
          length: rawInput.lengthCm,
          width: rawInput.widthCm,
          height: rawInput.heightCm,
        }
      : undefined;

  const carriers = await prisma.carrier.findMany({
    where: { isActive: true },
    include: { config: true, rateCards: true },
    orderBy: { name: 'asc' },
  });

  const activeWithConfig = carriers.filter((c) => c.config !== null);
  const settled = await Promise.allSettled(
    activeWithConfig.map((carrier) =>
      fetchCarrierQuotes(
        carrier,
        {
          originPincode,
          destinationPincode,
          zone,
          weightKg: rawInput.weightKg,
          dimensionsCm,
          paymentMode: rawInput.paymentMode,
          declaredValueInr: rawInput.declaredValueInr,
          shipmentType: rawInput.shipmentType,
        },
        { registry: opts.registry, timeoutMs },
      ),
    ),
  );

  const options: RateComparisonOptionDto[] = [];
  const skippedCarriers: RateComparisonFailureDto[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < activeWithConfig.length; i++) {
    const carrier = activeWithConfig[i];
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

    for (const quote of quotes) {
      const pricing = computeDynamicCarrierPricing(quote, carrier.config!, {
        userRole: opts.userRole,
        paymentMode: rawInput.paymentMode,
        codAmountInr: effectiveCodAmountInr,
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

  const successRates = await fetchCarrierDeliverySuccessRates(activeWithConfig.map((c) => c.id));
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
  });

  return { quote, pricing };
}
