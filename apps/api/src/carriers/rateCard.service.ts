import { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  RATE_ZONES,
  SERVICE_TYPES,
  type CarrierWeightRules,
  type DimensionsCm,
  type RateZone,
  type ServiceType,
} from '@mca/shared';
import { prisma } from '../db/prisma';

const PINCODE_REGEX = /^\d{6}$/;

// 3-digit metro pincode prefixes across India
const METRO_PREFIXES_3 = new Set([
  '400', // Mumbai
  '411', // Pune
  '560', // Bengaluru
  '600', // Chennai
  '500', // Hyderabad
  '700', // Kolkata
  '380', // Ahmedabad
]);

// 2-digit metro prefixes (Delhi NCR)
const METRO_PREFIXES_2 = new Set(['11']);

// 3-digit NCR prefixes (Gurugram, Noida, Ghaziabad, Faridabad)
const METRO_PREFIXES_3_NCR = new Set(['121', '122', '201']);

// Special / difficult terrain prefixes (J&K/Ladakh, North-East, Islands)
const SPECIAL_PREFIXES_2 = new Set(['18', '19', '78', '79']);
const SPECIAL_PREFIXES_3 = new Set(['744', '682']);

export function isValidIndianPincode(pincode: string): boolean {
  return PINCODE_REGEX.test(pincode.trim());
}

/**
 * Resolves an Indian origin + destination pincode pair into a standard rate zone:
 * LOCAL -> ZONAL -> SPECIAL -> METRO -> ROI.
 */
export function resolveZone(originPin: string, destPin: string): RateZone {
  const origin = originPin.trim();
  const dest = destPin.trim();

  if (!isValidIndianPincode(origin) || !isValidIndianPincode(dest)) {
    throw new Error('Origin and destination must be valid 6-digit Indian pincodes');
  }

  // Same 3-digit SCF prefix (e.g. Kota 324xxx -> 324xxx)
  if (origin.slice(0, 3) === dest.slice(0, 3)) {
    return 'LOCAL';
  }

  // Same state/region: Rajasthan (30-34) or matching 2-digit postal circle
  const origin2 = origin.slice(0, 2);
  const dest2 = dest.slice(0, 2);
  const isRajasthan = (p2: string) => p2 >= '30' && p2 <= '34';
  if (origin2 === dest2 || (isRajasthan(origin2) && isRajasthan(dest2))) {
    return 'ZONAL';
  }

  // Special zones (J&K, Ladakh, North-East, A&N, Lakshadweep)
  const dest3 = dest.slice(0, 3);
  if (SPECIAL_PREFIXES_2.has(dest2) || SPECIAL_PREFIXES_3.has(dest3)) {
    return 'SPECIAL';
  }

  // Major metro hubs
  if (
    METRO_PREFIXES_2.has(dest2) ||
    METRO_PREFIXES_3.has(dest3) ||
    METRO_PREFIXES_3_NCR.has(dest3)
  ) {
    return 'METRO';
  }

  return 'ROI';
}

/**
 * Computes chargeable weight (kg) dynamically from `carrier_configs` rules using
 * integer milligram arithmetic to prevent IEEE-754 floating-point drift.
 */
export function computeChargeableWeight(
  deadWeightKg: number,
  dimensionsCm: DimensionsCm | undefined,
  rules: CarrierWeightRules,
): number {
  if (!Number.isFinite(deadWeightKg) || deadWeightKg <= 0) {
    throw new Error('Dead weight must be a positive number');
  }
  if (!Number.isFinite(rules.volumetricDivisor) || rules.volumetricDivisor <= 0) {
    throw new Error('Volumetric divisor must be positive');
  }
  if (!Number.isFinite(rules.minWeightKg) || rules.minWeightKg <= 0) {
    throw new Error('Minimum weight must be positive');
  }
  if (!Number.isFinite(rules.weightSlabKg) || rules.weightSlabKg <= 0) {
    throw new Error('Weight slab must be positive');
  }

  const deadMg = Math.round(deadWeightKg * 1000);
  const minMg = Math.round(rules.minWeightKg * 1000);
  const slabMg = Math.round(rules.weightSlabKg * 1000);

  let volMg = 0;
  if (dimensionsCm) {
    const { length, width, height } = dimensionsCm;
    if (length <= 0 || width <= 0 || height <= 0) {
      throw new Error('Dimensions (L, W, H) must be positive numbers');
    }
    // 1 cm = 10 mm -> (L*10 * W*10 * H*10) mm^3 / divisor = exact milligrams
    const volMm3 = Math.round(length * 10) * Math.round(width * 10) * Math.round(height * 10);
    volMg = Math.ceil(volMm3 / rules.volumetricDivisor);
  }

  const effectiveMg = Math.max(deadMg, volMg, minMg);
  if (effectiveMg <= minMg) {
    return minMg / 1000;
  }

  const extraSlabs = Math.floor((effectiveMg - minMg + slabMg - 1) / slabMg);
  const chargeableMg = minMg + extraSlabs * slabMg;
  return chargeableMg / 1000;
}

export interface RateCardPricingInput {
  baseWeightKg: number | string;
  baseRateInr: number | string;
  addlSlabRateInr: number | string;
  fuelSurchargePct: number | string;
}

export interface RateCardPriceBreakdown {
  baseFreightInr: number;
  fuelSurchargeInr: number;
  totalCarrierCostInr: number;
}

/**
 * Calculates base + additional slab freight + fuel surcharge in integer paise
 * so currency rounding stays exact.
 */
export function calculateRateCardPrice(
  rateCard: RateCardPricingInput,
  chargeableWeightKg: number,
  weightSlabKg: number,
): RateCardPriceBreakdown {
  if (chargeableWeightKg <= 0 || weightSlabKg <= 0) {
    throw new Error('Chargeable weight and weight slab must be positive');
  }

  const baseWeightMg = Math.round(Number(rateCard.baseWeightKg) * 1000);
  const chargeableMg = Math.round(chargeableWeightKg * 1000);
  const slabMg = Math.round(weightSlabKg * 1000);

  const baseRatePaise = Math.round(Number(rateCard.baseRateInr) * 100);
  const addlRatePaise = Math.round(Number(rateCard.addlSlabRateInr) * 100);
  const fuelBps = Math.round(Number(rateCard.fuelSurchargePct) * 100); // 1% = 100 bps

  let baseFreightPaise = baseRatePaise;
  if (chargeableMg > baseWeightMg) {
    const extraSlabs = Math.floor((chargeableMg - baseWeightMg + slabMg - 1) / slabMg);
    baseFreightPaise += extraSlabs * addlRatePaise;
  }

  const fuelSurchargePaise = Math.round((baseFreightPaise * fuelBps) / 10000);
  const totalPaise = baseFreightPaise + fuelSurchargePaise;

  return {
    baseFreightInr: baseFreightPaise / 100,
    fuelSurchargeInr: fuelSurchargePaise / 100,
    totalCarrierCostInr: totalPaise / 100,
  };
}

// ── CSV Rate-Card Parser ───────────────────────────────

export interface ParsedRateCardRow {
  zone: RateZone;
  serviceType: ServiceType;
  baseWeightKg: number;
  baseRateInr: number;
  addlSlabRateInr: number;
  fuelSurchargePct: number;
  eddMinDays: number;
  eddMaxDays: number;
}

export interface RateCardCsvError {
  row: number;
  field: string;
  message: string;
}

export interface RateCardCsvParseResult {
  validRows: ParsedRateCardRow[];
  errors: RateCardCsvError[];
}

const REQUIRED_CSV_HEADERS = [
  'zone',
  'service_type',
  'base_weight_kg',
  'base_rate_inr',
  'addl_slab_rate_inr',
  'fuel_surcharge_pct',
  'edd_min_days',
  'edd_max_days',
] as const;

const csvRowSchema = z
  .object({
    zone: z.enum(RATE_ZONES),
    service_type: z.enum(SERVICE_TYPES),
    base_weight_kg: z.coerce.number().finite().positive('Must be > 0'),
    base_rate_inr: z.coerce.number().finite().nonnegative('Cannot be negative'),
    addl_slab_rate_inr: z.coerce.number().finite().nonnegative('Cannot be negative'),
    fuel_surcharge_pct: z.coerce
      .number()
      .finite()
      .min(0, 'Cannot be negative')
      .max(100, 'Cannot exceed 100%'),
    edd_min_days: z.coerce.number().int().min(1, 'Must be at least 1 day'),
    edd_max_days: z.coerce.number().int().min(1, 'Must be at least 1 day'),
  })
  .refine((data) => data.edd_min_days <= data.edd_max_days, {
    message: 'edd_min_days cannot exceed edd_max_days',
    path: ['edd_min_days'],
  });

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/**
 * Parses and Zod-validates a rate-card CSV string, returning valid rows and
 * structured 1-based row-level errors `{ row, field, message }`.
 */
export function parseRateCardCsv(csvContent: string): RateCardCsvParseResult {
  const lines = csvContent
    .replace(/^\uFEFF/, '') // Strip UTF-8 BOM if present
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return {
      validRows: [],
      errors: [{ row: 1, field: 'file', message: 'CSV file is empty' }],
    };
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const missingHeaders = REQUIRED_CSV_HEADERS.filter((h) => !headers.includes(h));
  if (missingHeaders.length > 0) {
    return {
      validRows: [],
      errors: [
        {
          row: 1,
          field: 'headers',
          message: `Missing required columns: ${missingHeaders.join(', ')}`,
        },
      ],
    };
  }

  if (lines.length === 1) {
    return {
      validRows: [],
      errors: [{ row: 1, field: 'file', message: 'CSV contains no data rows' }],
    };
  }

  const headerIndex = new Map(headers.map((h, idx) => [h, idx]));
  const validRows: ParsedRateCardRow[] = [];
  const errors: RateCardCsvError[] = [];

  for (let i = 1; i < lines.length; i++) {
    const rowNum = i + 1; // 1-indexed file row (header = row 1)
    const cells = splitCsvLine(lines[i]);

    const rawRecord: Record<string, string> = {};
    for (const col of REQUIRED_CSV_HEADERS) {
      const idx = headerIndex.get(col)!;
      rawRecord[col] = cells[idx] ?? '';
    }

    const parsed = csvRowSchema.safeParse(rawRecord);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        errors.push({
          row: rowNum,
          field: issue.path[0] ? String(issue.path[0]) : 'row',
          message: issue.message,
        });
      }
      continue;
    }

    validRows.push({
      zone: parsed.data.zone,
      serviceType: parsed.data.service_type,
      baseWeightKg: parsed.data.base_weight_kg,
      baseRateInr: parsed.data.base_rate_inr,
      addlSlabRateInr: parsed.data.addl_slab_rate_inr,
      fuelSurchargePct: parsed.data.fuel_surcharge_pct,
      eddMinDays: parsed.data.edd_min_days,
      eddMaxDays: parsed.data.edd_max_days,
    });
  }

  return { validRows, errors };
}

/**
 * Replaces all rate cards for a carrier inside a PostgreSQL transaction.
 */
export async function replaceCarrierRateCards(
  carrierId: string,
  rows: ParsedRateCardRow[],
  txClient?: Prisma.TransactionClient,
): Promise<number> {
  const execute = async (tx: Prisma.TransactionClient): Promise<number> => {
    const carrier = await tx.carrier.findUnique({ where: { id: carrierId }, select: { id: true } });
    if (!carrier) {
      throw new Error(`Carrier not found: ${carrierId}`);
    }

    await tx.rateCard.deleteMany({ where: { carrierId } });
    if (rows.length === 0) return 0;

    const result = await tx.rateCard.createMany({
      data: rows.map((r) => ({
        carrierId,
        zone: r.zone,
        serviceType: r.serviceType,
        baseWeightKg: r.baseWeightKg.toFixed(3),
        baseRateInr: r.baseRateInr.toFixed(2),
        addlSlabRateInr: r.addlSlabRateInr.toFixed(2),
        fuelSurchargePct: r.fuelSurchargePct.toFixed(2),
        eddMinDays: r.eddMinDays,
        eddMaxDays: r.eddMaxDays,
      })),
    });

    return result.count;
  };

  return txClient ? execute(txClient) : prisma.$transaction(execute);
}
