import { describe, it, expect } from 'vitest';
import { Prisma } from '@prisma/client';
import {
  CanonicalStatus,
  UserRole,
  IntegrationMode,
  CarrierSegment,
  PaymentMode,
  MarkupType,
  KycStatus,
  NdrAction,
  WalletTxnType,
  TrackingSource,
  DiscrepancyStatus,
  NotificationType,
  PayoutMethod,
  ClaimStatus,
  ClaimReason,
  BulkJobStatus,
  BulkRowStatus,
  BookingChannel,
  CounterPaymentMode,
  DeliveryVerificationMode,
  CheckoutSessionStatus,
  CheckoutPaymentFlow,
  PartnerSplitStatus,
  CarrierPayableStatus,
  CarrierSettlementMode,
} from '@prisma/client';

describe('Prisma Schema Validation', () => {
  // ── Enum validation ──────────────────────────────────

  it('defines exactly 15 canonical statuses matching SRS Section 3.5', () => {
    const expected = [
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
    ];
    const actual = Object.values(CanonicalStatus);
    expect(actual).toEqual(expected);
    expect(actual).toHaveLength(15);
  });

  it('defines all 5 user roles per SRS Section 2', () => {
    expect(Object.values(UserRole)).toEqual([
      'SUPER_ADMIN',
      'HUB_OPERATOR',
      'VENDOR',
      'RETAIL_CUSTOMER',
      'GUEST',
    ]);
  });

  it('defines carrier integration modes', () => {
    expect(Object.values(IntegrationMode)).toEqual(['API', 'RATE_CARD', 'HYBRID']);
  });

  it('defines carrier segments', () => {
    expect(Object.values(CarrierSegment)).toEqual(['PARCEL', 'INTL', 'B2B']);
  });

  it('defines payment modes', () => {
    expect(Object.values(PaymentMode)).toEqual(['PREPAID', 'COD']);
  });

  it('defines markup types', () => {
    expect(Object.values(MarkupType)).toEqual(['FLAT', 'PCT']);
  });

  it('defines KYC statuses per SRS FR-AUTH-03', () => {
    expect(Object.values(KycStatus)).toEqual([
      'UNVERIFIED',
      'KYC_SUBMITTED',
      'APPROVED',
      'REJECTED',
    ]);
  });

  it('defines NDR action types per SRS FR-RET-01', () => {
    expect(Object.values(NdrAction)).toEqual(['PENDING', 'REATTEMPT', 'RTO']);
  });

  it('defines wallet transaction types', () => {
    expect(Object.values(WalletTxnType)).toEqual(['CREDIT', 'DEBIT']);
  });

  it('defines tracking event sources', () => {
    expect(Object.values(TrackingSource)).toEqual(['WEBHOOK', 'POLL', 'HUB_SCAN']);
  });

  it('defines weight discrepancy and notification enums', () => {
    expect(Object.values(DiscrepancyStatus)).toEqual([
      'OPEN',
      'ACCEPTED',
      'DISPUTED',
      'RESOLVED_UPHELD',
      'RESOLVED_WAIVED',
    ]);
    expect(Object.values(NotificationType)).toEqual([
      'WEIGHT_DISCREPANCY',
      'NDR_OPEN',
      'WEBHOOK_DLQ',
      'RTO_CHARGED',
      'COD_REMITTED',
      'CLAIM_UPDATE',
      'BULK_BOOKING_DONE',
    ]);
  });

  it('defines Milestone 4 enums for payouts, claims, and bulk booking', () => {
    expect(Object.values(PayoutMethod)).toEqual(['BANK_NEFT', 'WALLET_CREDIT']);
    expect(Object.values(ClaimStatus)).toEqual([
      'SUBMITTED',
      'UNDER_REVIEW',
      'APPROVED',
      'REJECTED',
      'PAID',
    ]);
    expect(Object.values(ClaimReason)).toEqual(['LOST', 'DAMAGED']);
    expect(Object.values(BulkJobStatus)).toEqual([
      'QUEUED',
      'PROCESSING',
      'COMPLETED',
      'PARTIAL_FAILURE',
      'FAILED',
    ]);
    expect(Object.values(BulkRowStatus)).toEqual(['PENDING', 'BOOKED', 'FAILED']);
    expect(Object.values(BookingChannel)).toEqual([
      'PORTAL',
      'BULK_CSV',
      'HUB_COUNTER',
      'PARTNER_API',
    ]);
    expect(Object.values(CounterPaymentMode)).toEqual(['CASH', 'UPI', 'CARD']);
    expect(Object.values(CheckoutSessionStatus)).toEqual([
      'OPEN',
      'COMPLETED',
      'EXPIRED',
      'CANCELLED',
    ]);
    expect(Object.values(CheckoutPaymentFlow)).toEqual([
      'PREPAID_SPLIT',
      'COD_SPLIT',
      'VENDOR_WALLET',
    ]);
    expect(Object.values(PartnerSplitStatus)).toEqual([
      'PENDING_DELIVERY',
      'SETTLED_VIA_PG_SPLIT',
      'SETTLED_VIA_VENDOR_WALLET',
      'READY_FOR_REMITTANCE',
      'REMITTED',
      'RTO_CHARGED',
      'CANCELLED_REFUNDED',
    ]);
    expect(Object.values(CarrierPayableStatus)).toEqual([
      'ACCRUED',
      'NETTED_BY_CARRIER',
      'SETTLED_TO_CARRIER',
      'REVERSED',
    ]);
    expect(Object.values(CarrierSettlementMode)).toEqual([
      'CARRIER_WALLET_AUTO',
      'BANK_NEFT',
      'COD_NETTED',
    ]);
  });

  // ── Model existence ──────────────────────────────────

  it('exposes all 26 data models (M1-M4 + Partner API, Hosted Checkout & 4-Way Split Settlement)', () => {
    const expected = [
      'User',
      'VendorProfile',
      'Carrier',
      'CarrierConfig',
      'RateCard',
      'Shipment',
      'TrackingEvent',
      'NdrCase',
      'HubManifest',
      'ManifestShipment',
      'Wallet',
      'WalletLedger',
      'CodRemittance',
      'AuditLog',
      'WeightDiscrepancy',
      'Notification',
      'GstInvoice',
      'ShipmentClaim',
      'BulkBookingJob',
      'BulkBookingRow',
      'VendorApiKey',
      'VendorWebhookConfig',
      'PartnerCheckoutSession',
      'CarrierSettlementBatch',
      'PartnerPaymentSplit',
      'WebhookDeliveryLog',
    ];
    const models = Object.values(Prisma.ModelName);
    for (const name of expected) {
      expect(models).toContain(name);
    }
    expect(models).toHaveLength(expected.length);
  });

  // ── Type safety: Decimal for money, never Float ──────

  it('uses Decimal (not Float) for all currency fields on Shipment', () => {
    const shipment = Prisma.dmmf.datamodel.models.find((m) => m.name === 'Shipment');
    const currencyFields = [
      'carrierCostInr',
      'codFeeInr',
      'customerPriceInr',
      'gstInr',
      'declaredValue',
      'codAmount',
      'carrierCodSettledInr',
      'insuredValueInr',
      'insuranceFeeInr',
      'fuelSurchargeInr',
      'docketFeeInr',
      'odaFeeInr',
      'oversizeFeeInr',
      'handlingSecurityFeeInr',
    ];
    for (const name of currencyFields) {
      const field = shipment!.fields.find((f) => f.name === name);
      expect(field?.type, `${name} must be Decimal`).toBe('Decimal');
    }
  });

  it('uses Decimal (not Float) for all currency fields on GstInvoice, ShipmentClaim, and CodRemittance', () => {
    const gstInvoice = Prisma.dmmf.datamodel.models.find((m) => m.name === 'GstInvoice');
    for (const name of ['taxableAmountInr', 'cgstInr', 'sgstInr', 'igstInr', 'totalAmountInr']) {
      const field = gstInvoice!.fields.find((f) => f.name === name);
      expect(field?.type, `GstInvoice.${name} must be Decimal`).toBe('Decimal');
    }

    const claim = Prisma.dmmf.datamodel.models.find((m) => m.name === 'ShipmentClaim');
    for (const name of [
      'declaredValueInr',
      'claimedAmountInr',
      'liabilityCapInr',
      'approvedAmountInr',
    ]) {
      const field = claim!.fields.find((f) => f.name === name);
      expect(field?.type, `ShipmentClaim.${name} must be Decimal`).toBe('Decimal');
    }

    const remit = Prisma.dmmf.datamodel.models.find((m) => m.name === 'CodRemittance');
    for (const name of ['totalCodInr', 'deductionsInr', 'netPayableInr']) {
      const field = remit!.fields.find((f) => f.name === name);
      expect(field?.type, `CodRemittance.${name} must be Decimal`).toBe('Decimal');
    }
  });

  it('enforces uniqueness on M4 invoice, claim, remittance, and bulk job keys', () => {
    const gstInvoice = Prisma.dmmf.datamodel.models.find((m) => m.name === 'GstInvoice');
    expect(gstInvoice!.fields.find((f) => f.name === 'invoiceNumber')?.isUnique).toBe(true);
    expect(gstInvoice!.fields.find((f) => f.name === 'shipmentId')?.isUnique).toBe(true);

    const claim = Prisma.dmmf.datamodel.models.find((m) => m.name === 'ShipmentClaim');
    expect(claim!.fields.find((f) => f.name === 'claimNumber')?.isUnique).toBe(true);
    expect(claim!.fields.find((f) => f.name === 'shipmentId')?.isUnique).toBe(true);

    const remit = Prisma.dmmf.datamodel.models.find((m) => m.name === 'CodRemittance');
    expect(remit!.fields.find((f) => f.name === 'batchCode')?.isUnique).toBe(true);
    expect(remit!.fields.find((f) => f.name === 'idempotencyKey')?.isUnique).toBe(true);

    const bulkJob = Prisma.dmmf.datamodel.models.find((m) => m.name === 'BulkBookingJob');
    expect(bulkJob!.uniqueFields).toContainEqual(['userId', 'idempotencyKey']);

    const bulkRow = Prisma.dmmf.datamodel.models.find((m) => m.name === 'BulkBookingRow');
    expect(bulkRow!.uniqueFields).toContainEqual(['jobId', 'rowIndex']);
  });

  it('uses Decimal for differentialInr and weights on WeightDiscrepancy', () => {
    const wd = Prisma.dmmf.datamodel.models.find((m) => m.name === 'WeightDiscrepancy');
    for (const name of [
      'differentialInr',
      'declaredWeightKg',
      'actualWeightKg',
      'declaredChargeableKg',
      'actualChargeableKg',
    ]) {
      const field = wd!.fields.find((f) => f.name === name);
      expect(field?.type, `${name} must be Decimal`).toBe('Decimal');
    }
  });

  it('uses Decimal (not Float) for all weight fields on Shipment', () => {
    const shipment = Prisma.dmmf.datamodel.models.find((m) => m.name === 'Shipment');
    const weightFields = ['declaredWeightKg', 'chargeableWeightKg', 'actualHubWeightKg'];
    for (const name of weightFields) {
      const field = shipment!.fields.find((f) => f.name === name);
      expect(field?.type, `${name} must be Decimal`).toBe('Decimal');
    }
  });

  it('uses Decimal for all currency fields on WalletLedger', () => {
    const ledger = Prisma.dmmf.datamodel.models.find((m) => m.name === 'WalletLedger');
    for (const name of ['amountInr', 'balanceAfterInr']) {
      const field = ledger!.fields.find((f) => f.name === name);
      expect(field?.type, `${name} must be Decimal`).toBe('Decimal');
    }
  });

  it('uses Decimal for all currency fields on CarrierConfig', () => {
    const config = Prisma.dmmf.datamodel.models.find((m) => m.name === 'CarrierConfig');
    const currencyFields = [
      'retailMarkup',
      'vendorMarkup',
      'hubHandlingFee',
      'codFeeMin',
      'liabilityCapInr',
      'docketFeeInr',
      'odaSurchargeInr',
      'oversizeFeeInr',
      'fragileHandlingFeeInr',
      'criticalSecurityFeeInr',
      'otpPodFeeInr',
      'insuranceMinFeeInr',
      'maxInsuredValueInr',
    ];
    for (const name of currencyFields) {
      const field = config!.fields.find((f) => f.name === name);
      expect(field?.type, `${name} must be Decimal`).toBe('Decimal');
    }
    expect(Object.values(DeliveryVerificationMode)).toEqual([
      'STANDARD',
      'OTP_VERIFIED',
      'SIGNATURE_PHOTO_POD',
    ]);
  });

  // ── Key unique constraints ───────────────────────────

  it('has composite unique on TrackingEvent for idempotency', () => {
    const te = Prisma.dmmf.datamodel.models.find((m) => m.name === 'TrackingEvent');
    const unique = te!.uniqueFields;
    expect(unique).toContainEqual(['shipmentId', 'rawCarrierStatus', 'eventTimestamp']);
  });

  it('has unique idempotencyKey on WalletLedger', () => {
    const wl = Prisma.dmmf.datamodel.models.find((m) => m.name === 'WalletLedger');
    const field = wl!.fields.find((f) => f.name === 'idempotencyKey');
    expect(field?.isUnique).toBe(true);
  });

  // ── Self-referencing FK on Shipment ──────────────────

  it('Shipment has self-referencing parentShipmentId for reverse returns', () => {
    const shipment = Prisma.dmmf.datamodel.models.find((m) => m.name === 'Shipment');
    const field = shipment!.fields.find((f) => f.name === 'parentShipmentId');
    expect(field).toBeDefined();
    expect(field!.isRequired).toBe(false);
  });
});
