import type {
  CanonicalStatus,
  CarrierSegment,
  FulfillmentMode,
  PaymentMode,
  RateZone,
  ServiceType,
  ShipmentType,
} from './index';

export interface AddressInfo {
  name: string;
  phone: string;
  line1: string;
  line2?: string;
  city: string;
  state: string;
  pincode: string;
}

export interface DimensionsCm {
  length: number;
  width: number;
  height: number;
}

export interface ServiceabilityResult {
  serviceable: boolean;
  carrierCode: string;
  zone: RateZone;
  codAvailable: boolean;
  reason?: string;
}

export interface RateRequest {
  originPin: string;
  destPin: string;
  deadWeightKg: number;
  dimensionsCm?: DimensionsCm;
  paymentMode: PaymentMode;
  declaredValueInr: number;
  shipmentType: ShipmentType;
}

export interface CarrierQuote {
  carrierCode: string;
  serviceType: ServiceType;
  serviceName: string;
  zone: RateZone;
  chargeableWeightKg: number;
  baseFreightInr: number;
  fuelSurchargeInr: number;
  totalCarrierCostInr: number;
  eddMinDays: number;
  eddMaxDays: number;
  passThroughEdd: string;
}

export interface BookingPayload {
  orderNumber: string;
  fulfillmentMode: FulfillmentMode;
  paymentMode: PaymentMode;
  codAmountInr?: number;
  declaredValueInr: number;
  ewayBillNo?: string;
  weightKg: number;
  dimensionsCm?: DimensionsCm;
  serviceType: ServiceType;
  origin: AddressInfo;
  destination: AddressInfo;
}

export interface ShipmentCreationResult {
  awbNumber: string;
  carrierCode: string;
  routingCode?: string;
  labelUrl?: string;
  passThroughEdd?: string;
}

export interface CancellationResult {
  success: boolean;
  awbNumber: string;
  message: string;
}

export interface PickupResult {
  success: boolean;
  manifestId: string;
  pickupToken: string;
  scheduledAt: string;
}

export interface ReturnPayload {
  parentOrderNumber: string;
  parentAwbNumber: string;
  weightKg: number;
  dimensionsCm?: DimensionsCm;
  declaredValueInr: number;
  pickupFrom: AddressInfo;
  returnTo: AddressInfo;
  reason?: string;
}

export interface CanonicalTrackingEvent {
  awbNumber: string;
  canonicalStatus: CanonicalStatus;
  rawCarrierStatus: string;
  location?: string;
  remarks?: string;
  eventTimestamp: Date;
  rawPayload?: unknown;
}

export interface CarrierWeightRules {
  volumetricDivisor: number;
  minWeightKg: number;
  weightSlabKg: number;
  segment?: CarrierSegment;
}

/** Carrier Adapter contract per SRS Section 5.1 */
export interface ICarrierAdapter {
  readonly carrierCode: string;
  checkServiceability(
    originPin: string,
    destPin: string,
    mode: 'PREPAID' | 'COD',
  ): Promise<ServiceabilityResult>;
  getRates(req: RateRequest): Promise<CarrierQuote[]>;
  createShipment(payload: BookingPayload): Promise<ShipmentCreationResult>;
  cancelShipment(awb: string): Promise<CancellationResult>;
  schedulePickup(manifestId: string, awbs: string[]): Promise<PickupResult>;
  trackShipment(awb: string): Promise<CanonicalTrackingEvent[]>;
  createReversePickup(payload: ReturnPayload): Promise<ShipmentCreationResult>;
  parseWebhook(headers: Record<string, string>, rawBody: unknown): Promise<CanonicalTrackingEvent>;
}
