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
export const SHIPMENT_DIRECTIONS = ['FORWARD', 'REVERSE'] as const;
export type ShipmentDirection = (typeof SHIPMENT_DIRECTIONS)[number];

/** Fulfillment modes */
export const FULFILLMENT_MODES = ['PICKUP', 'HUB_DROP'] as const;
export type FulfillmentMode = (typeof FULFILLMENT_MODES)[number];

/** Payment modes */
export const PAYMENT_MODES = ['PREPAID', 'COD'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

/** Markup types for platform margin */
export const MARKUP_TYPES = ['FLAT', 'PCT'] as const;
export type MarkupType = (typeof MARKUP_TYPES)[number];

/** Wallet transaction types */
export const WALLET_TXN_TYPES = ['CREDIT', 'DEBIT'] as const;
export type WalletTxnType = (typeof WALLET_TXN_TYPES)[number];

/** Wallet ledger categories */
export const WALLET_LEDGER_CATEGORIES = [
  'WALLET_TOPUP',
  'PAYMENT_GATEWAY',
  'SHIPMENT_BOOKING',
  'BOOKING_REVERSAL',
  'CANCELLATION_REFUND',
  'WEIGHT_DISCREPANCY',
  'RTO_CHARGE',
  'HUB_HANDLING',
  'COD_REMITTANCE',
  'CLAIM_PAYOUT',
  'COUNTER_COLLECTION',
  'COUNTER_REFUND',
  'CHECKOUT_SPLIT_SETTLEMENT',
] as const;
export type WalletLedgerCategory = (typeof WALLET_LEDGER_CATEGORIES)[number];

export const BOOKING_CHANNELS = ['PORTAL', 'BULK_CSV', 'HUB_COUNTER', 'PARTNER_API'] as const;
export type BookingChannel = (typeof BOOKING_CHANNELS)[number];

export const COUNTER_PAYMENT_MODES = ['CASH', 'UPI', 'CARD'] as const;
export type CounterPaymentMode = (typeof COUNTER_PAYMENT_MODES)[number];

export const DELIVERY_VERIFICATION_MODES = [
  'STANDARD',
  'OTP_VERIFIED',
  'SIGNATURE_PHOTO_POD',
] as const;
export type DeliveryVerificationMode = (typeof DELIVERY_VERIFICATION_MODES)[number];

/** Smart routing tags per SRS FR-RATE-06 */
export const RATE_SMART_TAGS = ['CHEAPEST', 'FASTEST', 'RECOMMENDED'] as const;
export type RateSmartTag = (typeof RATE_SMART_TAGS)[number];

/** Vendor KYC status per SRS FR-AUTH-03 */
export type KycStatus = 'UNVERIFIED' | 'KYC_SUBMITTED' | 'APPROVED' | 'REJECTED';

export * from './carrier';

import type { AddressInfo, DimensionsCm } from './carrier';

// ── Milestone 2 DTOs: Rate Comparison ──────────────────

export interface RateCompareRequestDto {
  originPincode?: string;
  destinationPincode: string;
  weightKg: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  paymentMode: PaymentMode;
  declaredValueInr: number;
  codAmountInr?: number;
  shipmentType: ShipmentType;
  pieceCount?: number;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  insuranceOpted?: boolean;
}

export interface CarrierCapabilityGapDto {
  code: string;
  label: string;
  detail: string;
}

export interface IneligibleCarrierDto {
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  segment: CarrierSegment;
  missingCapabilities: CarrierCapabilityGapDto[];
}

export interface RateComparisonOptionDto {
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  segment: CarrierSegment;
  integrationMode: IntegrationMode;
  source: 'API' | 'RATE_CARD';
  serviceType: ServiceType;
  serviceName: string;
  zone: RateZone;
  chargeableWeightKg: number;
  baseFreightInr: number;
  fuelSurchargeInr: number;
  docketFeeInr?: number;
  odaFeeInr?: number;
  oversizeFeeInr?: number;
  handlingSecurityFeeInr?: number;
  insuranceFeeInr?: number;
  insuredValueInr?: number;
  liabilityCapInr?: number;
  effectiveCoverageCapInr?: number;
  insuranceAvailable?: boolean;
  supportsFragile?: boolean;
  supportsCriticalCargo?: boolean;
  supportsOtpPod?: boolean;
  supportsSignaturePhotoPod?: boolean;
  supportsMultiPiece?: boolean;
  carrierCostInr: number;
  codFeeInr: number;
  hubHandlingFeeInr: number;
  platformMarkupInr: number;
  subtotalInr: number;
  gstRatePct: number;
  gstInr: number;
  finalPriceInr: number;
  eddMinDays: number;
  eddMaxDays: number;
  passThroughEdd: string;
  estimatedDeliveryDate: string;
  tags: RateSmartTag[];
  recommendedScore: number;
}

export type RateQuoteOptionDto = RateComparisonOptionDto;

export interface RateComparisonFailureDto {
  carrierCode: string;
  carrierName: string;
  reason: string;
}

export interface RateCompareResponseDto {
  pricingTier: 'RETAIL' | 'VENDOR';
  originPincode: string;
  destinationPincode: string;
  zone: RateZone;
  options: RateComparisonOptionDto[];
  ineligibleCarriers?: IneligibleCarrierDto[];
  eligibleCount?: number;
  ineligibleCount?: number;
  skippedCarriers: RateComparisonFailureDto[];
  warnings: string[];
}

export type RateComparisonResponseDto = RateCompareResponseDto;

// ── Milestone 2 DTOs: Wallet & Ledger ──────────────────

export interface WalletDto {
  id: string;
  userId: string;
  balanceInr: string;
  holdAmountInr: string;
  creditLimitInr: string;
  availableBalanceInr: string;
  updatedAt: string;
}

export interface WalletLedgerEntryDto {
  id: string;
  walletId: string;
  txnType: WalletTxnType;
  category: string;
  amountInr: string;
  balanceAfterInr: string;
  idempotencyKey: string;
  referenceId: string | null;
  createdAt: string;
}

export interface WalletSummaryResponseDto {
  wallet: WalletDto;
}

export interface WalletLedgerResponseDto {
  entries: WalletLedgerEntryDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export type PaymentStubProvider = 'RAZORPAY_STUB' | 'CASHFREE_STUB';

export interface PaymentInitiateRequestDto {
  amountInr: number;
  purpose?: 'WALLET_TOPUP' | 'SHIPMENT_BOOKING';
  provider?: PaymentStubProvider;
}

export interface PaymentInitiateResponseDto {
  gatewayOrderId: string;
  provider: PaymentStubProvider;
  amountInr: number;
  currency: 'INR';
  stubConfirmation?: {
    gatewayPaymentId: string;
    gatewaySignature: string;
  };
}

export interface WalletTopupRequestDto {
  amountInr: number;
  gatewayOrderId: string;
  gatewayPaymentId: string;
  gatewaySignature: string;
  provider?: PaymentStubProvider;
}

export interface WalletTopupResponseDto {
  wallet: WalletDto;
  ledgerEntry: WalletLedgerEntryDto;
  idempotentReplay: boolean;
}

// ── Milestone 2 DTOs: Shipments & Booking ──────────────

export interface PaymentConfirmationDto {
  gatewayOrderId: string;
  gatewayPaymentId: string;
  gatewaySignature: string;
}

export interface CreateShipmentRequestDto {
  carrierCode: string;
  serviceType: ServiceType;
  fulfillmentMode: FulfillmentMode;
  paymentMode: PaymentMode;
  codAmountInr?: number;
  declaredValueInr: number;
  ewayBillNo?: string;
  weightKg: number;
  dimensionsCm?: DimensionsCm;
  shipmentType: ShipmentType;
  origin: AddressInfo;
  destination: AddressInfo;
  paymentConfirmation?: PaymentConfirmationDto;
  pieceCount?: number;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  specialHandlingNotes?: string;
  insuranceOpted?: boolean;
  tamperEvidentSealNo?: string;
}

export interface TrackingEventDto {
  id: string;
  canonicalStatus: CanonicalStatus;
  rawCarrierStatus: string;
  location: string | null;
  remarks: string | null;
  eventTimestamp: string;
  source: 'WEBHOOK' | 'POLL' | 'HUB_SCAN';
}

export interface ShipmentDto {
  id: string;
  orderNumber: string;
  userId: string;
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  awbNumber: string | null;
  direction: ShipmentDirection;
  serviceType: ServiceType;
  fulfillmentMode: FulfillmentMode;
  paymentMode: PaymentMode;
  codAmount: string | null;
  declaredValue: string;
  ewayBillNo: string | null;
  originJson: AddressInfo;
  destJson: AddressInfo;
  declaredWeightKg: string;
  dimensionsJson: DimensionsCm | null;
  chargeableWeightKg: string;
  actualHubWeightKg: string | null;
  carrierCostInr: string;
  codFeeInr: string | null;
  customerPriceInr: string;
  gstInr: string;
  passThroughEdd: string | null;
  routingCode: string | null;
  canonicalStatus: CanonicalStatus;
  labelUrl: string | null;
  parentShipmentId: string | null;
  isExternalReturn: boolean;
  externalLabelRef: string | null;
  bookingChannel: BookingChannel;
  bookedByStaffName: string | null;
  counterPaymentMode: CounterPaymentMode | null;
  counterPaymentRef: string | null;
  externalOrderId?: string | null;
  pickupAddressJson?: AddressInfo | null;
  hubBinLocation?: string | null;
  pieceCount?: number;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  specialHandlingNotes?: string | null;
  tamperEvidentSealNo?: string | null;
  insuranceOpted?: boolean;
  insuredValueInr?: string;
  insuranceFeeInr?: string;
  fuelSurchargeInr?: string;
  docketFeeInr?: string;
  odaFeeInr?: string;
  oversizeFeeInr?: string;
  handlingSecurityFeeInr?: string;
  createdAt: string;
  updatedAt: string;
  trackingEvents?: TrackingEventDto[];
}

export interface CreateShipmentResponseDto {
  shipment: ShipmentDto;
  wallet: WalletDto | null;
  idempotentReplay: boolean;
}

export interface ShipmentListResponseDto {
  shipments: ShipmentDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface ShipmentCancelResponseDto {
  shipment: ShipmentDto;
  refundedInr: string;
  wallet: WalletDto;
}

// ── Milestone 3 DTOs: Tracking, Hub, Discrepancy & NDR ─

export const DISCREPANCY_STATUSES = [
  'OPEN',
  'ACCEPTED',
  'DISPUTED',
  'RESOLVED_UPHELD',
  'RESOLVED_WAIVED',
] as const;
export type DiscrepancyStatus = (typeof DISCREPANCY_STATUSES)[number];

export const NOTIFICATION_TYPES = [
  'WEIGHT_DISCREPANCY',
  'NDR_OPEN',
  'WEBHOOK_DLQ',
  'RTO_CHARGED',
  'COD_REMITTED',
  'CLAIM_UPDATE',
  'BULK_BOOKING_DONE',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NDR_ACTIONS = ['PENDING', 'REATTEMPT', 'RTO'] as const;
export type NdrAction = (typeof NDR_ACTIONS)[number];

export interface PublicTrackingDto {
  orderNumber: string;
  awbNumber: string | null;
  carrierCode: string;
  carrierName: string;
  serviceType: ServiceType;
  fulfillmentMode: FulfillmentMode;
  direction: ShipmentDirection;
  canonicalStatus: CanonicalStatus;
  passThroughEdd: string | null;
  originCity: string;
  originState: string;
  destinationCity: string;
  destinationState: string;
  currentLocation: string | null;
  lastTrackedAt: string | null;
  trackingEvents: TrackingEventDto[];
  updatedAt: string;
}

export interface WeightDiscrepancyDto {
  id: string;
  shipmentId: string;
  orderNumber: string;
  awbNumber: string | null;
  userId: string;
  declaredWeightKg: string;
  actualWeightKg: string;
  declaredChargeableKg: string;
  actualChargeableKg: string;
  differentialInr: string;
  status: DiscrepancyStatus;
  disputeDeadlineAt: string;
  disputeReason: string | null;
  resolutionNotes: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationDto {
  id: string;
  userId: string | null;
  targetRole: UserRole | null;
  type: NotificationType;
  title: string;
  message: string;
  referenceId: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface HubManifestDto {
  id: string;
  manifestCode: string;
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  hubOperatorId: string;
  parcelCount: number;
  pickupToken: string | null;
  manifestPdfUrl: string | null;
  handedOverAt: string | null;
  createdAt: string;
}

export interface PendingHandoverShipmentDto extends ShipmentDto {
  inwardScannedAt?: string | null;
}

export interface PendingHandoverGroupDto {
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  parcelCount: number;
  totalWeightKg: string;
  shipments: PendingHandoverShipmentDto[];
}

export interface HubPendingHandoverCarrierSummaryDto {
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  parcelCount: number;
  totalWeightKg: string;
}

export interface HubPendingHandoverResponseDto {
  groups: PendingHandoverGroupDto[];
  carrierSummary: HubPendingHandoverCarrierSummaryDto[];
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  matchingShipmentIds?: string[];
}

export interface HubManifestListResponseDto {
  manifests: HubManifestDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface NdrCaseDto {
  id: string;
  shipmentId: string;
  orderNumber: string;
  awbNumber: string | null;
  carrierCode: string;
  carrierName: string;
  reasonCode: string;
  attemptCount: number;
  actionTaken: NdrAction;
  updatedPhone: string | null;
  updatedInstructions: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ── Milestone 4 DTOs: GST Invoices, COD Remittance, Claims, Analytics & Bulk ─

export const REMITTANCE_STATUSES = ['PENDING', 'PROCESSING', 'PAID', 'FAILED'] as const;
export type RemittanceStatus = (typeof REMITTANCE_STATUSES)[number];

export const PAYOUT_METHODS = ['BANK_NEFT', 'WALLET_CREDIT'] as const;
export type PayoutMethod = (typeof PAYOUT_METHODS)[number];

export const CLAIM_STATUSES = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
  'PAID',
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const CLAIM_REASONS = ['LOST', 'DAMAGED'] as const;
export type ClaimReason = (typeof CLAIM_REASONS)[number];

export const BULK_JOB_STATUSES = [
  'QUEUED',
  'PROCESSING',
  'COMPLETED',
  'PARTIAL_FAILURE',
  'FAILED',
] as const;
export type BulkJobStatus = (typeof BULK_JOB_STATUSES)[number];

export const BULK_ROW_STATUSES = ['PENDING', 'BOOKED', 'FAILED'] as const;
export type BulkRowStatus = (typeof BULK_ROW_STATUSES)[number];

export const ANALYTICS_WINDOWS = ['today', '7d', '30d'] as const;
export type AnalyticsWindow = (typeof ANALYTICS_WINDOWS)[number];

export interface GstInvoiceDto {
  id: string;
  invoiceNumber: string;
  shipmentId: string;
  orderNumber: string;
  awbNumber: string | null;
  userId: string;
  sacCode: string;
  sellerGstin: string;
  buyerGstin: string | null;
  placeOfSupplyCode: string;
  isIntraState: boolean;
  taxableAmountInr: string;
  cgstInr: string;
  sgstInr: string;
  igstInr: string;
  totalAmountInr: string;
  pdfUrl: string;
  issuedAt: string;
}

export interface GstInvoiceListResponseDto {
  invoices: GstInvoiceDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface CodRemittanceDto {
  id: string;
  vendorId: string;
  vendorName: string;
  businessName: string | null;
  batchCode: string;
  totalCodInr: string;
  deductionsInr: string;
  netPayableInr: string;
  deductionsJson: Record<string, string> | null;
  payoutMethod: PayoutMethod;
  status: RemittanceStatus;
  utrNumber: string | null;
  notes: string | null;
  shipmentCount: number;
  paidAt: string | null;
  createdAt: string;
}

export interface CodRemittancePreviewDto {
  vendorId: string;
  vendorName: string;
  businessName: string | null;
  eligibleShipmentCount: number;
  carrierSettledCount: number;
  carrierSettledInr: string;
  totalCodInr: string;
  pendingDuesInr: string;
  netPayableInr: string;
  maskedBankAccount: string | null;
  ifscCode: string | null;
  shipments: Array<{
    id: string;
    orderNumber: string;
    awbNumber: string | null;
    carrierCode: string;
    codAmountInr: string;
    carrierCodSettledInr: string | null;
    carrierCodRef: string | null;
  }>;
}

export interface CodRemittanceListResponseDto {
  remittances: CodRemittanceDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  eligibleSummary?: {
    shipmentCount: number;
    totalCodInr: string;
  };
}

export interface CarrierCodSettlementImportResultDto {
  matchedCount: number;
  unmatchedAwbs: string[];
  variances: Array<{
    awbNumber: string;
    expectedCodInr: string;
    settledInr: string;
    diffInr: string;
  }>;
}

export interface ShipmentClaimDto {
  id: string;
  claimNumber: string;
  shipmentId: string;
  orderNumber: string;
  awbNumber: string | null;
  userId: string;
  ownerName?: string;
  ownerEmail?: string;
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  reason: ClaimReason;
  description: string;
  evidenceUrls: string[];
  declaredValueInr: string;
  claimedAmountInr: string;
  liabilityCapInr: string;
  approvedAmountInr: string | null;
  status: ClaimStatus;
  adminNotes: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ShipmentClaimListResponseDto {
  claims: ShipmentClaimDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface BulkBookingRowDto {
  id: string;
  rowIndex: number;
  status: BulkRowStatus;
  shipmentId: string | null;
  orderNumber: string | null;
  awbNumber: string | null;
  errorMessage: string | null;
}

export interface BulkBookingJobDto {
  id: string;
  userId: string;
  filename: string;
  status: BulkJobStatus;
  totalRows: number;
  processedRows: number;
  successCount: number;
  failureCount: number;
  createdAt: string;
  completedAt: string | null;
}

export interface BulkBookingJobDetailDto extends BulkBookingJobDto {
  rows: BulkBookingRowDto[];
}

export interface BulkBookingJobListResponseDto {
  jobs: BulkBookingJobDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface AdminKpiSummaryDto {
  window: AnalyticsWindow;
  totalShipments: number;
  activeInTransitCount: number;
  deliveredCount: number;
  deliveredPct: number;
  rtoCount: number;
  rtoPct: number;
  openNdrCount: number;
  grossRevenueInr: string;
  netMarginInr: string;
}

export interface CarrierPerformanceRowDto {
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  segment: CarrierSegment;
  isActive: boolean;
  orderVolume: number;
  deliveredCount: number;
  deliverySuccessPct: number;
  rtoCount: number;
  rtoPct: number;
  lostOrDamagedCount: number;
  avgDeliveryHours: number | null;
  avgSlaHours: number | null;
  grossRevenueInr: string;
  netMarginInr: string;
}

export interface AdminExceptionQueueDto {
  stuckShipments: Array<{
    id: string;
    orderNumber: string;
    awbNumber: string | null;
    carrierCode: string;
    canonicalStatus: CanonicalStatus;
    hoursStuck: number;
  }>;
  openWeightDisputes: Array<{
    id: string;
    shipmentId: string;
    orderNumber: string;
    differentialInr: string;
    status: DiscrepancyStatus;
    createdAt: string;
  }>;
  pendingVendorKycs: Array<{
    userId: string;
    name: string;
    email: string;
    phone: string;
    businessName: string | null;
    gstin: string | null;
    createdAt: string;
  }>;
  overdueCodRemittances: Array<{
    vendorId: string;
    vendorName: string;
    shipmentId: string;
    orderNumber: string;
    awbNumber: string | null;
    carrierCode: string;
    codAmountInr: string;
    deliveredAt: string;
    vendorPayoutDays: number;
    daysOverdue: number;
  }>;
}

export interface AdminAnalyticsOverviewDto {
  kpis: AdminKpiSummaryDto;
  carrierMatrix: CarrierPerformanceRowDto[];
  exceptions: AdminExceptionQueueDto;
}

export const ADMIN_SHIPMENT_WINDOWS = ['all', 'today', '7d', '30d'] as const;
export type AdminShipmentWindow = (typeof ADMIN_SHIPMENT_WINDOWS)[number];

export type AdminCodSettlementStatus =
  | 'NOT_COD'
  | 'UNREMITTED'
  | 'SETTLED_BY_CARRIER'
  | RemittanceStatus;

export interface AdminShipmentListItemDto {
  id: string;
  orderNumber: string;
  awbNumber: string | null;
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  serviceType: ServiceType;
  fulfillmentMode: FulfillmentMode;
  direction: ShipmentDirection;
  paymentMode: PaymentMode;
  canonicalStatus: CanonicalStatus;
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  ownerRole: UserRole;
  originCity: string;
  originPincode: string;
  destCity: string;
  destState: string;
  destPincode: string;
  declaredWeightKg: string;
  chargeableWeightKg: string;
  actualHubWeightKg: string | null;
  declaredValueInr: string;
  customerPriceInr: string;
  carrierCostInr: string;
  gstInr: string;
  netMarginInr: string;
  codAmountInr: string | null;
  carrierCodSettledInr: string | null;
  codSettlementStatus: AdminCodSettlementStatus;
  invoiceNumber: string | null;
  manifestCode: string | null;
  remittanceBatchCode: string | null;
  discrepancyStatus: DiscrepancyStatus | null;
  claimStatus: ClaimStatus | null;
  bookingChannel: BookingChannel;
  bookedByStaffName: string | null;
  counterPaymentMode: CounterPaymentMode | null;
  counterPaymentRef: string | null;
  externalOrderId?: string | null;
  pickupAddressJson?: AddressInfo | null;
  hubBinLocation?: string | null;
  pieceCount?: number;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  specialHandlingNotes?: string | null;
  tamperEvidentSealNo?: string | null;
  insuranceOpted?: boolean;
  insuredValueInr?: string;
  insuranceFeeInr?: string;
  fuelSurchargeInr?: string;
  docketFeeInr?: string;
  odaFeeInr?: string;
  oversizeFeeInr?: string;
  handlingSecurityFeeInr?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminShipmentSummaryDto {
  totalCount: number;
  deliveredCount: number;
  inTransitCount: number;
  rtoCount: number;
  cancelledCount: number;
  grossRevenueInr: string;
  carrierCostInr: string;
  gstInr: string;
  netMarginInr: string;
  codTotalInr: string;
}

export interface AdminShipmentListResponseDto {
  shipments: AdminShipmentListItemDto[];
  summary: AdminShipmentSummaryDto;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface AdminShipmentDetailDto {
  id: string;
  orderNumber: string;
  awbNumber: string | null;
  direction: ShipmentDirection;
  serviceType: ServiceType;
  fulfillmentMode: FulfillmentMode;
  paymentMode: PaymentMode;
  canonicalStatus: CanonicalStatus;
  routingCode: string | null;
  passThroughEdd: string | null;
  ewayBillNo: string | null;
  labelUrl: string | null;
  parentShipmentId: string | null;
  isExternalReturn: boolean;
  externalLabelRef: string | null;
  bookingChannel: BookingChannel;
  bookedByStaffName: string | null;
  counterPaymentMode: CounterPaymentMode | null;
  counterPaymentRef: string | null;
  externalOrderId?: string | null;
  pickupAddressJson?: AddressInfo | null;
  lastTrackedAt: string | null;
  createdAt: string;
  updatedAt: string;
  owner: {
    id: string;
    name: string;
    email: string;
    phone: string;
    role: UserRole;
    kycStatus: KycStatus;
    vendorProfile: {
      businessName: string;
      gstin: string | null;
      pan: string;
    } | null;
  };
  carrier: {
    id: string;
    code: string;
    name: string;
    segment: CarrierSegment;
    integrationMode: IntegrationMode;
  };
  origin: AddressInfo;
  destination: AddressInfo;
  weights: {
    declaredWeightKg: string;
    dimensionsCm: DimensionsCm | null;
    chargeableWeightKg: string;
    actualHubWeightKg: string | null;
  };
  financials: {
    declaredValueInr: string;
    carrierCostInr: string;
    markupInr: string;
    codFeeInr: string;
    gstInr: string;
    customerPriceInr: string;
    netMarginInr: string;
    codAmountInr: string | null;
    carrierCodSettledInr: string | null;
    carrierCodSettledAt: string | null;
    carrierCodRef: string | null;
    fuelSurchargeInr?: string;
    docketFeeInr?: string;
    odaFeeInr?: string;
    oversizeFeeInr?: string;
    handlingSecurityFeeInr?: string;
    insuranceFeeInr?: string;
    insuredValueInr?: string;
  };
  handling?: {
    hubBinLocation: string | null;
    pieceCount: number;
    isFragile: boolean;
    isCritical: boolean;
    isOdaPincode: boolean;
    deliveryVerificationMode: DeliveryVerificationMode;
    specialHandlingNotes: string | null;
    tamperEvidentSealNo: string | null;
    insuranceOpted: boolean;
  };
  gstInvoice: {
    id: string;
    invoiceNumber: string;
    sacCode: string;
    sellerGstin: string;
    buyerGstin: string | null;
    placeOfSupplyCode: string;
    isIntraState: boolean;
    taxableAmountInr: string;
    cgstInr: string;
    sgstInr: string;
    igstInr: string;
    totalAmountInr: string;
    issuedAt: string;
  } | null;
  weightDiscrepancy: WeightDiscrepancyDto | null;
  manifest: {
    id: string;
    manifestCode: string;
    pickupToken: string | null;
    handedOverAt: string | null;
    createdAt: string;
  } | null;
  ndrCases: Array<{
    id: string;
    reasonCode: string;
    attemptCount: number;
    actionTaken: NdrAction;
    updatedPhone: string | null;
    updatedInstructions: string | null;
    resolvedAt: string | null;
    createdAt: string;
  }>;
  claim: ShipmentClaimDto | null;
  codRemittance: {
    id: string;
    batchCode: string;
    status: RemittanceStatus;
    payoutMethod: PayoutMethod;
    utrNumber: string | null;
    paidAt: string | null;
    createdAt: string;
  } | null;
  trackingEvents: TrackingEventDto[];
}

export interface WalkInCounterBookingRequestDto {
  carrierId: string;
  serviceType: ServiceType;
  shipmentType: ShipmentType;
  actualWeightKg: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  declaredValueInr: number;
  ewayBillNumber?: string;
  sender: AddressInfo;
  receiver: AddressInfo;
  counterPaymentMode: CounterPaymentMode;
  counterPaymentRef?: string;
  pieceCount?: number;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  specialHandlingNotes?: string;
  tamperEvidentSealNo?: string;
  insuranceOpted?: boolean;
}

export interface WalkInCounterBookingResponseDto {
  shipment: ShipmentDto;
  invoice: GstInvoiceDto | null;
  idempotentReplay: boolean;
}

export interface HubCounterShiftSummaryDto {
  window: AdminShipmentWindow;
  totalCount: number;
  cancelledCount: number;
  totalCollectedInr: string;
  refundedTotalInr: string;
  cashTotalInr: string;
  upiTotalInr: string;
  cardTotalInr: string;
}

export interface HubCounterBookingsResponseDto {
  bookings: ShipmentDto[];
  summary: HubCounterShiftSummaryDto;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

// ── Slice 8A: Hub Operational-Only DTOs (Zero Financials) ─

export interface HubPendingInwardItemDto {
  id: string;
  orderNumber: string;
  awbNumber: string | null;
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  serviceType: ServiceType;
  fulfillmentMode: FulfillmentMode;
  canonicalStatus: CanonicalStatus;
  paymentMode: PaymentMode;
  senderName: string;
  senderPhone: string;
  originCity: string;
  originPincode: string;
  receiverName: string;
  receiverPhone: string;
  destCity: string;
  destState: string;
  destPincode: string;
  declaredWeightKg: string;
  chargeableWeightKg: string;
  dimensionsCm: DimensionsCm | null;
  pieceCount: number;
  isFragile: boolean;
  isCritical: boolean;
  isOdaPincode: boolean;
  deliveryVerificationMode: DeliveryVerificationMode;
  specialHandlingNotes: string | null;
  insuranceOpted: boolean;
  hubBinLocation: string | null;
  bookingChannel: BookingChannel;
  externalOrderId?: string | null;
  pickupAddress?: AddressInfo | null;
  createdAt: string;
}

export interface HubPendingInwardResponseDto {
  items: HubPendingInwardItemDto[];
  total: number;
}

export interface HubParcelSearchItemDto {
  id: string;
  orderNumber: string;
  awbNumber: string | null;
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  serviceType: ServiceType;
  fulfillmentMode: FulfillmentMode;
  paymentMode: PaymentMode;
  canonicalStatus: CanonicalStatus;
  bookingChannel: BookingChannel;
  senderName: string;
  senderPhone: string;
  originCity: string;
  originPincode: string;
  receiverName: string;
  receiverPhone: string;
  destCity: string;
  destState: string;
  destPincode: string;
  declaredWeightKg: string;
  chargeableWeightKg: string;
  actualHubWeightKg: string | null;
  hubBinLocation: string | null;
  pieceCount: number;
  isFragile: boolean;
  isCritical: boolean;
  isOdaPincode: boolean;
  deliveryVerificationMode: DeliveryVerificationMode;
  tamperEvidentSealNo: string | null;
  insuranceOpted: boolean;
  manifestCode: string | null;
  externalOrderId?: string | null;
  pickupAddress?: AddressInfo | null;
  createdAt: string;
  updatedAt: string;
}

export interface HubParcelSearchResponseDto {
  parcels: HubParcelSearchItemDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface HubParcelOperationalDetailDto {
  id: string;
  orderNumber: string;
  awbNumber: string | null;
  direction: ShipmentDirection;
  serviceType: ServiceType;
  fulfillmentMode: FulfillmentMode;
  paymentMode: PaymentMode;
  canonicalStatus: CanonicalStatus;
  bookingChannel: BookingChannel;
  routingCode: string | null;
  passThroughEdd: string | null;
  ewayBillNo: string | null;
  labelUrl: string | null;
  carrier: {
    id: string;
    code: string;
    name: string;
  };
  origin: AddressInfo;
  destination: AddressInfo;
  externalOrderId?: string | null;
  pickupAddress?: AddressInfo | null;
  declaredWeightKg: string;
  chargeableWeightKg: string;
  actualHubWeightKg: string | null;
  dimensionsCm: DimensionsCm | null;
  hubBinLocation: string | null;
  pieceCount: number;
  isFragile: boolean;
  isCritical: boolean;
  isOdaPincode: boolean;
  deliveryVerificationMode: DeliveryVerificationMode;
  specialHandlingNotes: string | null;
  tamperEvidentSealNo: string | null;
  insuranceOpted: boolean;
  manifest: {
    id: string;
    manifestCode: string;
    pickupToken: string | null;
    handedOverAt: string | null;
    createdAt: string;
  } | null;
  trackingEvents: TrackingEventDto[];
  createdAt: string;
  updatedAt: string;
}

// ── Slice 8B: Partner API, Hosted Checkout & 4-Way Split Settlement ──────

export const CHECKOUT_SESSION_STATUSES = [
  'OPEN',
  'COMPLETED',
  'EXPIRED',
  'CANCELLED',
] as const;
export type CheckoutSessionStatus = (typeof CHECKOUT_SESSION_STATUSES)[number];

export const CHECKOUT_PAYMENT_FLOWS = [
  'PREPAID_SPLIT',
  'COD_SPLIT',
  'VENDOR_WALLET',
] as const;
export type CheckoutPaymentFlow = (typeof CHECKOUT_PAYMENT_FLOWS)[number];

export const PARTNER_SPLIT_STATUSES = [
  'PENDING_DELIVERY',
  'SETTLED_VIA_PG_SPLIT',
  'SETTLED_VIA_VENDOR_WALLET',
  'READY_FOR_REMITTANCE',
  'REMITTED',
  'RTO_CHARGED',
  'CANCELLED_REFUNDED',
] as const;
export type PartnerSplitStatus = (typeof PARTNER_SPLIT_STATUSES)[number];

export const CARRIER_PAYABLE_STATUSES = [
  'ACCRUED',
  'NETTED_BY_CARRIER',
  'SETTLED_TO_CARRIER',
  'REVERSED',
] as const;
export type CarrierPayableStatus = (typeof CARRIER_PAYABLE_STATUSES)[number];

export const CARRIER_SETTLEMENT_MODES = [
  'CARRIER_WALLET_AUTO',
  'BANK_NEFT',
  'COD_NETTED',
] as const;
export type CarrierSettlementMode = (typeof CARRIER_SETTLEMENT_MODES)[number];

export const PARTNER_WEBHOOK_EVENTS = [
  'shipment.booked',
  'shipment.received_at_hub',
  'shipment.handed_over',
  'shipment.delivered',
  'shipment.rto',
  'shipment.cancelled',
  'settlement.split_updated',
] as const;
export type PartnerWebhookEventType = (typeof PARTNER_WEBHOOK_EVENTS)[number];

export interface VendorApiKeyDto {
  id: string;
  name: string;
  keyPrefix: string;
  isActive: boolean;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface VendorWebhookConfigDto {
  webhookUrl: string;
  isActive: boolean;
  maskedSecret: string | null;
  hasSecret: boolean;
  pgLinkedAccountId: string | null;
  defaultPickupAddress: AddressInfo | null;
  updatedAt: string | null;
}

export interface WebhookDeliveryLogDto {
  id: string;
  eventId: string;
  eventType: string;
  targetUrl: string;
  statusCode: number | null;
  responseBody: string | null;
  attemptCount: number;
  deliveredAt: string | null;
  failedAt: string | null;
  createdAt: string;
}

export interface VendorIntegrationsOverviewDto {
  apiKeys: VendorApiKeyDto[];
  webhookConfig: VendorWebhookConfigDto;
  recentLogs: WebhookDeliveryLogDto[];
  allowedOriginPincodePrefixes: string[];
}

/** Vendor-scoped split statement DTO — strictly omits carrierShareInr & mcaNetMarginInr */
export interface VendorPartnerSplitStatementDto {
  id: string;
  shipmentId: string;
  externalOrderId: string | null;
  orderNumber: string;
  awbNumber: string | null;
  carrierName: string;
  carrierCode: string;
  paymentFlow: CheckoutPaymentFlow;
  splitStatus: PartnerSplitStatus;
  goodsAmountInr: string;
  deliveryFeeInr: string;
  totalCollectedInr: string;
  vendorNetPayableInr: string;
  rtoRecoveryChargedInr: string;
  pgVendorTransferRef: string | null;
  vendorSettledAt: string | null;
  createdAt: string;
}

export interface VendorPartnerSplitsSummaryDto {
  totalGoodsValueInr: string;
  settledToVendorInr: string;
  pendingCodVendorInr: string;
  corporateWalletBilledInr: string;
}

export interface VendorPartnerSplitsResponseDto {
  splits: VendorPartnerSplitStatementDto[];
  summary: VendorPartnerSplitsSummaryDto;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface CreateCheckoutSessionRequestDto {
  externalOrderId: string;
  itemsSummary: string;
  goodsAmountInr: number;
  pickupAddress: AddressInfo;
  customerAddress: AddressInfo;
  deadWeightKg: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  pieceCount?: number;
  declaredValueInr?: number;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  insuranceOpted?: boolean;
  allowCustomerOptionChanges?: boolean;
  allowPrepaid?: boolean;
  allowCod?: boolean;
  billingMode?: CheckoutPaymentFlow;
  returnUrl?: string;
  cancelUrl?: string;
}

export interface CheckoutSessionCreatedDto {
  sessionId: string;
  sessionToken: string;
  externalOrderId: string;
  billingMode: CheckoutPaymentFlow;
  checkoutUrl: string;
  expiresAt: string;
  idempotentReplay: boolean;
}

export interface PublicCheckoutRateOptionDto {
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  segment: CarrierSegment;
  serviceType: ServiceType;
  serviceName: string;
  zone: RateZone;
  chargeableWeightKg: number;
  gstRatePct: number;
  gstInr: number;
  finalPriceInr: number;
  eddMinDays: number;
  eddMaxDays: number;
  passThroughEdd: string;
  estimatedDeliveryDate: string;
  tags: RateSmartTag[];
  recommendedScore: number;
  insuranceFeeInr: number;
  insuranceAvailable: boolean;
  effectiveCoverageCapInr: number;
  supportsFragile: boolean;
  supportsCriticalCargo: boolean;
  supportsOtpPod: boolean;
  supportsSignaturePhotoPod: boolean;
  supportsMultiPiece: boolean;
}

export interface PublicCheckoutRatesResponseDto {
  paymentMode: PaymentMode;
  zone: RateZone;
  options: PublicCheckoutRateOptionDto[];
  ineligibleCarriers: IneligibleCarrierDto[];
  eligibleCount: number;
  ineligibleCount: number;
}

export interface ConfirmCheckoutResponseDto {
  sessionToken: string;
  externalOrderId: string;
  orderNumber: string;
  awbNumber: string;
  carrierCode: string;
  carrierName: string;
  paymentFlow: CheckoutPaymentFlow;
  goodsAmountInr: string;
  deliveryFeeInr: string;
  totalCollectedInr: string;
  pgVendorTransferRef: string | null;
  trackingUrl: string;
  returnUrlWithParams: string | null;
  idempotentReplay: boolean;
}

export interface PublicCheckoutSessionDto {
  sessionToken: string;
  vendorBusinessName: string;
  externalOrderId: string;
  itemsSummary: string;
  goodsAmountInr: string;
  pickupCity: string;
  pickupPincode: string;
  customerAddress: AddressInfo;
  deadWeightKg: number;
  dimensionsCm: DimensionsCm | null;
  pieceCount: number;
  declaredValueInr: number;
  isFragile: boolean;
  isCritical: boolean;
  isOdaPincode: boolean;
  deliveryVerificationMode: DeliveryVerificationMode;
  insuranceOpted: boolean;
  allowCustomerOptionChanges: boolean;
  allowPrepaid: boolean;
  allowCod: boolean;
  billingMode: CheckoutPaymentFlow;
  status: CheckoutSessionStatus;
  expiresAt: string;
  completedAt: string | null;
  cancelUrl: string | null;
  receipt: ConfirmCheckoutResponseDto | null;
}

export interface ConfirmCheckoutRequestDto {
  carrierCode: string;
  serviceType: ServiceType;
  paymentMode?: PaymentMode;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  insuranceOpted?: boolean;
  paymentConfirmation?: PaymentConfirmationDto;
}

export interface PartnerShipmentStatusDto {
  shipmentId: string;
  externalOrderId: string | null;
  orderNumber: string;
  awbNumber: string | null;
  carrierCode: string;
  carrierName: string;
  canonicalStatus: CanonicalStatus;
  trackingUrl: string;
  labelUrl: string | null;
  split: VendorPartnerSplitStatementDto | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminPartnerSplitDto {
  id: string;
  shipmentId: string;
  orderNumber: string;
  awbNumber: string | null;
  externalOrderId: string | null;
  vendorId: string;
  vendorName: string;
  businessName: string | null;
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  paymentFlow: CheckoutPaymentFlow;
  splitStatus: PartnerSplitStatus;
  carrierPayableStatus: CarrierPayableStatus;
  goodsAmountInr: string;
  deliveryFeeInr: string;
  totalCollectedInr: string;
  carrierShareInr: string;
  gstReserveInr: string;
  mcaNetMarginInr: string;
  vendorNetPayableInr: string;
  rtoRecoveryChargedInr: string;
  pgPaymentId: string | null;
  pgVendorTransferRef: string | null;
  pgPlatformTransferRef: string | null;
  carrierSettlementRef: string | null;
  vendorSettledAt: string | null;
  carrierSettledAt: string | null;
  createdAt: string;
}

export interface AdminCarrierPayableRollupDto {
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  accruedCount: number;
  accruedPayableInr: string;
  settledCount: number;
  settledPayableInr: string;
}

export interface AdminPartnerSplitsSummaryDto {
  totalCollectedInr: string;
  totalVendorShareInr: string;
  totalCarrierPayableAccruedInr: string;
  totalCarrierSettledInr: string;
  totalGstReserveInr: string;
  totalMcaNetMarginInr: string;
  cancelledCount?: number;
}

export interface CarrierSettlementBatchDto {
  id: string;
  batchCode: string;
  carrierId: string;
  carrierCode: string;
  carrierName: string;
  settlementMode: CarrierSettlementMode;
  shipmentCount: number;
  totalCarrierPayableInr: string;
  paymentReference: string;
  settledAt: string;
  createdAt: string;
}

export interface AdminPartnerSplitsResponseDto {
  splits: AdminPartnerSplitDto[];
  summary: AdminPartnerSplitsSummaryDto;
  carrierRollups: AdminCarrierPayableRollupDto[];
  recentBatches: CarrierSettlementBatchDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
