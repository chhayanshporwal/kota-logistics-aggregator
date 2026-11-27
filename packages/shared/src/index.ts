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
export type UserRole = 'SUPER_ADMIN' | 'HUB_OPERATOR' | 'VENDOR' | 'RETAIL_CUSTOMER' | 'GUEST';

/** Carrier integration modes */
export type IntegrationMode = 'API' | 'RATE_CARD' | 'HYBRID';

/** Carrier segments */
export type CarrierSegment = 'PARCEL' | 'INTL' | 'B2B';

/** Shipment directions */
export type ShipmentDirection = 'FORWARD' | 'REVERSE';

/** Fulfillment modes */
export type FulfillmentMode = 'PICKUP' | 'HUB_DROP';

/** Payment modes */
export type PaymentMode = 'PREPAID' | 'COD';

/** Markup types for platform margin */
export type MarkupType = 'FLAT' | 'PCT';

/** Vendor KYC status per SRS FR-AUTH-03 */
export type KycStatus = 'UNVERIFIED' | 'KYC_SUBMITTED' | 'APPROVED' | 'REJECTED';
