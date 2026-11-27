import { createHmac, timingSafeEqual } from 'crypto';
import type {
  BookingPayload,
  CancellationResult,
  CanonicalStatus,
  CanonicalTrackingEvent,
  CarrierQuote,
  CarrierSegment,
  CarrierWeightRules,
  ICarrierAdapter,
  PickupResult,
  RateRequest,
  RateZone,
  ReturnPayload,
  ServiceabilityResult,
  ServiceType,
  ShipmentCreationResult,
} from '@mca/shared';
import { env } from '../../config/env';
import {
  calculateRateCardPrice,
  computeChargeableWeight,
  isValidIndianPincode,
  resolveZone,
} from '../rateCard.service';

const CANONICAL_STATUS_ALIASES: Record<string, CanonicalStatus> = {
  BOOKED: 'BOOKED',
  ORDER_CREATED: 'BOOKED',
  MANIFESTED: 'LABEL_GENERATED',
  LABEL_GENERATED: 'LABEL_GENERATED',
  PICKUP_SCHEDULED: 'PICKUP_SCHEDULED',
  PICKUP_ASSIGNED: 'PICKUP_SCHEDULED',
  RECEIVED_AT_HUB: 'RECEIVED_AT_HUB',
  HUB_INWARD: 'RECEIVED_AT_HUB',
  HANDED_OVER_TO_CARRIER: 'HANDED_OVER_TO_CARRIER',
  PICKED_UP: 'HANDED_OVER_TO_CARRIER',
  IN_TRANSIT: 'IN_TRANSIT',
  IT: 'IN_TRANSIT',
  DISPATCHED: 'IN_TRANSIT',
  OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY',
  OFD: 'OUT_FOR_DELIVERY',
  DELIVERED: 'DELIVERED',
  DLV: 'DELIVERED',
  NDR_OPEN: 'NDR_OPEN',
  NDR: 'NDR_OPEN',
  UNDELIVERED: 'NDR_OPEN',
  DELIVERY_ATTEMPT_FAILED: 'NDR_OPEN',
  RTO_INITIATED: 'RTO_INITIATED',
  RTO: 'RTO_INITIATED',
  RTO_IN_TRANSIT: 'RTO_IN_TRANSIT',
  RTO_IT: 'RTO_IN_TRANSIT',
  RTO_RECEIVED_AT_HUB: 'RTO_RECEIVED_AT_HUB',
  RTO_DELIVERED_TO_VENDOR: 'RTO_DELIVERED_TO_VENDOR',
  RTO_DELIVERED: 'RTO_DELIVERED_TO_VENDOR',
  CANCELLED: 'CANCELLED',
  CANCELED: 'CANCELLED',
  LOST_OR_DAMAGED: 'LOST_OR_DAMAGED',
  LOST: 'LOST_OR_DAMAGED',
  DAMAGED: 'LOST_OR_DAMAGED',
};

/** Maps raw carrier status strings strictly into one of the 15 CanonicalStatus values. */
export function mapCarrierStatusToCanonical(rawStatus: string): CanonicalStatus {
  const normalized = rawStatus.trim().toUpperCase().replace(/[\s-]+/g, '_');
  const mapped = CANONICAL_STATUS_ALIASES[normalized];
  if (!mapped) {
    throw new Error(`Unsupported carrier status code: ${rawStatus}`);
  }
  return mapped;
}

/** Computes HMAC-SHA256 hex digest for mock webhook payload signing. */
export function signMockWebhookPayload(rawBody: unknown, secret = env.mockWebhookSecret): string {
  const serialized = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody);
  return createHmac('sha256', secret).update(serialized).digest('hex');
}

/** Deterministic FNV-1a 32-bit hash returning an unsigned integer. */
function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const ZONE_TARIFF_MULTIPLIER: Record<RateZone, number> = {
  LOCAL: 1.0,
  ZONAL: 1.25,
  METRO: 1.5,
  ROI: 1.75,
  SPECIAL: 2.3,
};

const ZONE_EDD_OFFSET: Record<RateZone, number> = {
  LOCAL: 1,
  ZONAL: 2,
  METRO: 2,
  ROI: 4,
  SPECIAL: 6,
};

export interface MockAdapterOptions {
  carrierCode: string;
  segment: CarrierSegment;
  rules: CarrierWeightRules;
  webhookSecret?: string;
}

/**
 * Deterministic mock carrier adapter for MOCK_MODE=true.
 * Reads weight/volumetric rules from `carrier_configs` dynamically with zero Math.random().
 */
export class MockCarrierAdapter implements ICarrierAdapter {
  readonly carrierCode: string;
  private readonly segment: CarrierSegment;
  private readonly rules: CarrierWeightRules;
  private readonly webhookSecret: string;

  constructor(options: MockAdapterOptions) {
    this.carrierCode = options.carrierCode;
    this.segment = options.segment;
    this.rules = options.rules;
    this.webhookSecret = options.webhookSecret ?? env.mockWebhookSecret;
  }

  async checkServiceability(
    originPin: string,
    destPin: string,
    mode: 'PREPAID' | 'COD',
  ): Promise<ServiceabilityResult> {
    if (!isValidIndianPincode(originPin) || !isValidIndianPincode(destPin)) {
      return {
        serviceable: false,
        carrierCode: this.carrierCode,
        zone: 'ROI',
        codAvailable: false,
        reason: 'Invalid 6-digit Indian pincode',
      };
    }

    const zone = resolveZone(originPin, destPin);
    // Deterministic COD availability: INTL segment in mock mode supports PREPAID only
    const codAvailable = this.segment !== 'INTL';

    return {
      serviceable: mode === 'PREPAID' || codAvailable,
      carrierCode: this.carrierCode,
      zone,
      codAvailable,
      reason: mode === 'COD' && !codAvailable ? 'COD not supported on INTL segment' : undefined,
    };
  }

  async getRates(req: RateRequest): Promise<CarrierQuote[]> {
    const zone = resolveZone(req.originPin, req.destPin);
    const chargeableWeightKg = computeChargeableWeight(
      req.deadWeightKg,
      req.dimensionsCm,
      this.rules,
    );

    const services: ServiceType[] = this.segment === 'B2B' ? ['SURFACE'] : ['SURFACE', 'AIR'];
    const carrierFactor = 1 + (deterministicHash(this.carrierCode) % 21) / 100; // 1.00 - 1.20
    const zoneFactor = ZONE_TARIFF_MULTIPLIER[zone];

    const baseWeightKg = this.rules.minWeightKg;
    const baseBaseRate =
      this.segment === 'B2B' ? 180 : this.segment === 'INTL' ? 140 : 45;
    const addlPerSlab =
      this.segment === 'B2B' ? 28 : this.segment === 'INTL' ? 75 : 22;

    return services.map((serviceType) => {
      const airMultiplier = serviceType === 'AIR' ? 1.45 : 1.0;
      const baseRateInr = Number((baseBaseRate * zoneFactor * carrierFactor * airMultiplier).toFixed(2));
      const addlSlabRateInr = Number((addlPerSlab * zoneFactor * carrierFactor * airMultiplier).toFixed(2));
      const fuelSurchargePct = this.segment === 'B2B' ? 12 : 10;

      const price = calculateRateCardPrice(
        { baseWeightKg, baseRateInr, addlSlabRateInr, fuelSurchargePct },
        chargeableWeightKg,
        this.rules.weightSlabKg,
      );

      const baseEdd = ZONE_EDD_OFFSET[zone];
      const eddMinDays = serviceType === 'AIR' ? Math.max(1, baseEdd - 1) : baseEdd + 1;
      const eddMaxDays = eddMinDays + (this.segment === 'B2B' ? 2 : 1);

      return {
        carrierCode: this.carrierCode,
        serviceType,
        serviceName: `${this.carrierCode} ${serviceType === 'AIR' ? 'Air Express' : 'Surface'}`,
        zone,
        chargeableWeightKg,
        ...price,
        eddMinDays,
        eddMaxDays,
        passThroughEdd: `${eddMinDays}-${eddMaxDays} business days`,
      };
    });
  }

  async createShipment(payload: BookingPayload): Promise<ShipmentCreationResult> {
    const hash = deterministicHash(`${this.carrierCode}:${payload.orderNumber}`);
    const awbDigits = String(1000000000 + (hash % 8999999999));
    const awbNumber = `${this.carrierCode}-${awbDigits}`;
    const zone = resolveZone(payload.origin.pincode, payload.destination.pincode);
    const eddMin = payload.serviceType === 'AIR' ? Math.max(1, ZONE_EDD_OFFSET[zone] - 1) : ZONE_EDD_OFFSET[zone] + 1;

    return {
      awbNumber,
      carrierCode: this.carrierCode,
      routingCode: `${zone.slice(0, 3)}-${payload.destination.pincode.slice(0, 3)}`,
      labelUrl: `/mock-labels/${awbNumber}.pdf`,
      passThroughEdd: `${eddMin}-${eddMin + 1} business days`,
    };
  }

  async cancelShipment(awb: string): Promise<CancellationResult> {
    return {
      success: true,
      awbNumber: awb,
      message: `Mock shipment ${awb} cancelled with ${this.carrierCode}`,
    };
  }

  async schedulePickup(manifestId: string, awbs: string[]): Promise<PickupResult> {
    const tokenHash = deterministicHash(`${this.carrierCode}:${manifestId}:${awbs.join(',')}`);
    return {
      success: true,
      manifestId,
      pickupToken: `PKP-${this.carrierCode}-${String(tokenHash).slice(0, 6)}`,
      scheduledAt: '2026-01-01T10:00:00.000Z',
    };
  }

  async trackShipment(awb: string): Promise<CanonicalTrackingEvent[]> {
    const baseTime = Date.UTC(2026, 0, 1, 9, 0, 0);
    return [
      {
        awbNumber: awb,
        canonicalStatus: 'BOOKED',
        rawCarrierStatus: 'ORDER_CREATED',
        location: 'Kota, RJ',
        remarks: 'Shipment booked via MCA portal',
        eventTimestamp: new Date(baseTime),
      },
      {
        awbNumber: awb,
        canonicalStatus: 'PICKUP_SCHEDULED',
        rawCarrierStatus: 'PICKUP_ASSIGNED',
        location: 'Kota Hub, RJ',
        remarks: `Assigned to ${this.carrierCode} pickup executive`,
        eventTimestamp: new Date(baseTime + 3_600_000),
      },
      {
        awbNumber: awb,
        canonicalStatus: 'IN_TRANSIT',
        rawCarrierStatus: 'IT',
        location: 'Jaipur Transit Hub, RJ',
        remarks: 'In transit to destination facility',
        eventTimestamp: new Date(baseTime + 28_800_000),
      },
    ];
  }

  async createReversePickup(payload: ReturnPayload): Promise<ShipmentCreationResult> {
    const hash = deterministicHash(`REV:${this.carrierCode}:${payload.parentOrderNumber}`);
    const awbDigits = String(1000000000 + (hash % 8999999999));
    const awbNumber = `REV-${this.carrierCode}-${awbDigits}`;

    return {
      awbNumber,
      carrierCode: this.carrierCode,
      routingCode: `REV-${payload.returnTo.pincode.slice(0, 3)}`,
      labelUrl: `/mock-labels/${awbNumber}.pdf`,
      passThroughEdd: '3-5 business days',
    };
  }

  async parseWebhook(
    headers: Record<string, string>,
    rawBody: unknown,
  ): Promise<CanonicalTrackingEvent> {
    const sigHeaderKey = Object.keys(headers).find(
      (k) => k.toLowerCase() === 'x-carrier-signature',
    );
    const providedSig = sigHeaderKey ? headers[sigHeaderKey]?.trim() : undefined;
    if (!providedSig) {
      throw new Error('Missing webhook signature');
    }

    const expectedSig = signMockWebhookPayload(rawBody, this.webhookSecret);
    const providedBuf = Buffer.from(providedSig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      throw new Error('Invalid webhook signature');
    }

    const body = (typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody) as Record<
      string,
      unknown
    >;
    const awbNumber = typeof body?.awb === 'string' ? body.awb.trim() : '';
    const rawCarrierStatus = typeof body?.status === 'string' ? body.status.trim() : '';
    if (!awbNumber || !rawCarrierStatus) {
      throw new Error('Webhook payload must include awb and status');
    }

    const canonicalStatus = mapCarrierStatusToCanonical(rawCarrierStatus);
    const eventTimestamp =
      typeof body.timestamp === 'string' || typeof body.timestamp === 'number'
        ? new Date(body.timestamp)
        : new Date('2026-01-01T12:00:00.000Z');

    if (Number.isNaN(eventTimestamp.getTime())) {
      throw new Error('Invalid webhook event timestamp');
    }

    return {
      awbNumber,
      canonicalStatus,
      rawCarrierStatus,
      location: typeof body.location === 'string' ? body.location : undefined,
      remarks: typeof body.remarks === 'string' ? body.remarks : undefined,
      eventTimestamp,
      rawPayload: body,
    };
  }
}
