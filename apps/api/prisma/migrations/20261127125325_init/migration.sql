-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('SUPER_ADMIN', 'HUB_OPERATOR', 'VENDOR', 'RETAIL_CUSTOMER', 'GUEST');

-- CreateEnum
CREATE TYPE "KycStatus" AS ENUM ('UNVERIFIED', 'KYC_SUBMITTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CanonicalStatus" AS ENUM ('BOOKED', 'LABEL_GENERATED', 'PICKUP_SCHEDULED', 'RECEIVED_AT_HUB', 'HANDED_OVER_TO_CARRIER', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'NDR_OPEN', 'RTO_INITIATED', 'RTO_IN_TRANSIT', 'RTO_RECEIVED_AT_HUB', 'RTO_DELIVERED_TO_VENDOR', 'CANCELLED', 'LOST_OR_DAMAGED');

-- CreateEnum
CREATE TYPE "IntegrationMode" AS ENUM ('API', 'RATE_CARD', 'HYBRID');

-- CreateEnum
CREATE TYPE "CarrierSegment" AS ENUM ('PARCEL', 'INTL', 'B2B');

-- CreateEnum
CREATE TYPE "ShipmentDirection" AS ENUM ('FORWARD', 'REVERSE');

-- CreateEnum
CREATE TYPE "FulfillmentMode" AS ENUM ('PICKUP', 'HUB_DROP');

-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('PREPAID', 'COD');

-- CreateEnum
CREATE TYPE "MarkupType" AS ENUM ('FLAT', 'PCT');

-- CreateEnum
CREATE TYPE "TrackingSource" AS ENUM ('WEBHOOK', 'POLL', 'HUB_SCAN');

-- CreateEnum
CREATE TYPE "WalletTxnType" AS ENUM ('CREDIT', 'DEBIT');

-- CreateEnum
CREATE TYPE "NdrAction" AS ENUM ('PENDING', 'REATTEMPT', 'RTO');

-- CreateEnum
CREATE TYPE "RemittanceStatus" AS ENUM ('PENDING', 'PROCESSING', 'PAID', 'FAILED');

-- CreateEnum
CREATE TYPE "RateZone" AS ENUM ('LOCAL', 'ZONAL', 'METRO', 'ROI', 'SPECIAL');

-- CreateEnum
CREATE TYPE "ServiceType" AS ENUM ('AIR', 'SURFACE');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "role" "UserRole" NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "kyc_status" "KycStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_profiles" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "business_name" TEXT NOT NULL,
    "gstin" TEXT,
    "pan" TEXT NOT NULL,
    "bank_account_enc" TEXT NOT NULL,
    "ifsc" TEXT NOT NULL,
    "pickup_address_json" JSONB NOT NULL,
    "kyc_docs_json" JSONB,
    "verified_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendor_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carriers" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "segment" "CarrierSegment" NOT NULL,
    "integration_mode" "IntegrationMode" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_preset_default" BOOLEAN NOT NULL DEFAULT true,
    "credentials_enc" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "carriers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_configs" (
    "id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "volumetric_divisor" INTEGER NOT NULL,
    "min_weight_kg" DECIMAL(10,3) NOT NULL,
    "weight_slab_kg" DECIMAL(10,3) NOT NULL,
    "markup_type" "MarkupType" NOT NULL,
    "retail_markup" DECIMAL(12,2) NOT NULL,
    "vendor_markup" DECIMAL(12,2) NOT NULL,
    "hub_handling_fee" DECIMAL(12,2) NOT NULL,
    "cod_fee_pct" DECIMAL(5,2) NOT NULL,
    "cod_fee_min" DECIMAL(12,2) NOT NULL,
    "carrier_remit_days" INTEGER NOT NULL,
    "vendor_payout_days" INTEGER NOT NULL,
    "rto_charge_pct" DECIMAL(5,2) NOT NULL,
    "liability_cap_inr" DECIMAL(12,2) NOT NULL,
    "claim_window_days" INTEGER NOT NULL,
    "dispute_window_hrs" INTEGER NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "carrier_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_cards" (
    "id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "zone" "RateZone" NOT NULL,
    "service_type" "ServiceType" NOT NULL,
    "base_weight_kg" DECIMAL(10,3) NOT NULL,
    "base_rate_inr" DECIMAL(12,2) NOT NULL,
    "addl_slab_rate_inr" DECIMAL(12,2) NOT NULL,
    "fuel_surcharge_pct" DECIMAL(5,2) NOT NULL,
    "edd_min_days" INTEGER NOT NULL,
    "edd_max_days" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rate_cards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipments" (
    "id" UUID NOT NULL,
    "order_number" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "awb_number" TEXT,
    "direction" "ShipmentDirection" NOT NULL DEFAULT 'FORWARD',
    "fulfillment_mode" "FulfillmentMode" NOT NULL,
    "payment_mode" "PaymentMode" NOT NULL,
    "cod_amount" DECIMAL(12,2),
    "declared_value" DECIMAL(12,2) NOT NULL,
    "eway_bill_no" TEXT,
    "origin_json" JSONB NOT NULL,
    "dest_json" JSONB NOT NULL,
    "declared_weight_kg" DECIMAL(10,3) NOT NULL,
    "dimensions_json" JSONB,
    "chargeable_weight_kg" DECIMAL(10,3) NOT NULL,
    "actual_hub_weight_kg" DECIMAL(10,3),
    "carrier_cost_inr" DECIMAL(12,2) NOT NULL,
    "customer_price_inr" DECIMAL(12,2) NOT NULL,
    "gst_inr" DECIMAL(12,2) NOT NULL,
    "pass_through_edd" TEXT,
    "canonical_status" "CanonicalStatus" NOT NULL DEFAULT 'BOOKED',
    "label_url" TEXT,
    "parent_shipment_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracking_events" (
    "id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "canonical_status" "CanonicalStatus" NOT NULL,
    "raw_carrier_status" TEXT NOT NULL,
    "location" TEXT,
    "remarks" TEXT,
    "event_timestamp" TIMESTAMP(3) NOT NULL,
    "source" "TrackingSource" NOT NULL,
    "raw_payload" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tracking_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ndr_cases" (
    "id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "reason_code" TEXT NOT NULL,
    "attempt_count" INTEGER NOT NULL DEFAULT 1,
    "action_taken" "NdrAction" NOT NULL DEFAULT 'PENDING',
    "updated_instructions" TEXT,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ndr_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hub_manifests" (
    "id" UUID NOT NULL,
    "manifest_code" TEXT NOT NULL,
    "carrier_id" UUID NOT NULL,
    "hub_operator_id" UUID NOT NULL,
    "parcel_count" INTEGER NOT NULL,
    "manifest_pdf_url" TEXT,
    "handed_over_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_manifests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "manifest_shipments" (
    "id" UUID NOT NULL,
    "manifest_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,

    CONSTRAINT "manifest_shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallets" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "balance_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "hold_amount_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "credit_limit_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_ledger" (
    "id" UUID NOT NULL,
    "wallet_id" UUID NOT NULL,
    "txn_type" "WalletTxnType" NOT NULL,
    "category" TEXT NOT NULL,
    "amount_inr" DECIMAL(12,2) NOT NULL,
    "balance_after_inr" DECIMAL(12,2) NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "reference_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cod_remittances" (
    "id" UUID NOT NULL,
    "vendor_id" UUID NOT NULL,
    "batch_code" TEXT NOT NULL,
    "total_cod_inr" DECIMAL(12,2) NOT NULL,
    "deductions_inr" DECIMAL(12,2) NOT NULL,
    "net_payable_inr" DECIMAL(12,2) NOT NULL,
    "status" "RemittanceStatus" NOT NULL DEFAULT 'PENDING',
    "utr_number" TEXT,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cod_remittances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "actor_id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "old_value_json" JSONB,
    "new_value_json" JSONB,
    "ip_address" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_profiles_user_id_key" ON "vendor_profiles"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "carriers_code_key" ON "carriers"("code");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_configs_carrier_id_key" ON "carrier_configs"("carrier_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_order_number_key" ON "shipments"("order_number");

-- CreateIndex
CREATE INDEX "shipments_awb_number_idx" ON "shipments"("awb_number");

-- CreateIndex
CREATE INDEX "shipments_canonical_status_idx" ON "shipments"("canonical_status");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_events_shipment_id_raw_carrier_status_event_timest_key" ON "tracking_events"("shipment_id", "raw_carrier_status", "event_timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "hub_manifests_manifest_code_key" ON "hub_manifests"("manifest_code");

-- CreateIndex
CREATE UNIQUE INDEX "manifest_shipments_manifest_id_shipment_id_key" ON "manifest_shipments"("manifest_id", "shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallets_user_id_key" ON "wallets"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_ledger_idempotency_key_key" ON "wallet_ledger"("idempotency_key");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- AddForeignKey
ALTER TABLE "vendor_profiles" ADD CONSTRAINT "vendor_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_profiles" ADD CONSTRAINT "vendor_profiles_verified_by_fkey" FOREIGN KEY ("verified_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_configs" ADD CONSTRAINT "carrier_configs_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_configs" ADD CONSTRAINT "carrier_configs_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_cards" ADD CONSTRAINT "rate_cards_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_parent_shipment_id_fkey" FOREIGN KEY ("parent_shipment_id") REFERENCES "shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ndr_cases" ADD CONSTRAINT "ndr_cases_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hub_manifests" ADD CONSTRAINT "hub_manifests_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hub_manifests" ADD CONSTRAINT "hub_manifests_hub_operator_id_fkey" FOREIGN KEY ("hub_operator_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manifest_shipments" ADD CONSTRAINT "manifest_shipments_manifest_id_fkey" FOREIGN KEY ("manifest_id") REFERENCES "hub_manifests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manifest_shipments" ADD CONSTRAINT "manifest_shipments_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_ledger" ADD CONSTRAINT "wallet_ledger_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittances" ADD CONSTRAINT "cod_remittances_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
