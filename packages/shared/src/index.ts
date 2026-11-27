/** 15 canonical shipment statuses per SRS Section 3.5 */
export const CANONICAL_STATUSES = [
  'BOOKED',
  'LABEL_GENERATED',
  'PICKUP_SCHEDULED',
  'RECEIVED_AT_HUB',
  'HANDED_OVER_TO_CARRIER',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'NDR_OPEN',
  'RTO_INITIATED',
  'RTO_IN_TRANSIT',
  'RTO_RECEIVED_AT_HUB',
  'RTO_DELIVERED_TO_VENDOR',
  'CANCELLED',
  'LOST_OR_DAMAGED',
] as const;

export type CanonicalStatus = (typeof CANONICAL_STATUSES)[number];

/** User roles per SRS Section 2 */
export const USER_ROLES = [
  'SUPER_ADMIN',
  'HUB_OPERATOR',
  'VENDOR',
  'RETAIL_CUSTOMER',
  'GUEST',
] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Carrier integration modes */
export const INTEGRATION_MODES = ['API', 'RATE_CARD', 'HYBRID'] as const;
export type IntegrationMode = (typeof INTEGRATION_MODES)[number];

/** Carrier segments */
export const CARRIER_SEGMENTS = ['PARCEL', 'INTL', 'B2B'] as const;
export type CarrierSegment = (typeof CARRIER_SEGMENTS)[number];

/** Rate zones per SRS Section 6 */
export const RATE_ZONES = ['LOCAL', 'ZONAL', 'METRO', 'ROI', 'SPECIAL'] as const;
export type RateZone = (typeof RATE_ZONES)[number];

/** Service types per SRS Section 6 */
export const SERVICE_TYPES = ['AIR', 'SURFACE'] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

/** Shipment types per SRS FR-RATE-01 */
export const SHIPMENT_TYPES = ['DOCUMENT', 'PARCEL', 'B2B_FREIGHT'] as const;
export type ShipmentType = (typeof SHIPMENT_TYPES)[number];

/** Shipment directions */
export type ShipmentDirection = 'FORWARD' | 'REVERSE';

/** Fulfillment modes */
export type FulfillmentMode = 'PICKUP' | 'HUB_DROP';

/** Payment modes */
export type PaymentMode = 'PREPAID' | 'COD';

/** Markup types for platform margin */
export const MARKUP_TYPES = ['FLAT', 'PCT'] as const;
export type MarkupType = (typeof MARKUP_TYPES)[number];

/** Vendor KYC status per SRS FR-AUTH-03 */
export type KycStatus = 'UNVERIFIED' | 'KYC_SUBMITTED' | 'APPROVED' | 'REJECTED';

export * from './carrier';
