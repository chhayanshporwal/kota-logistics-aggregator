-- CreateEnum
CREATE TYPE "CheckoutSessionStatus" AS ENUM ('OPEN', 'COMPLETED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CheckoutPaymentFlow" AS ENUM ('PREPAID_SPLIT', 'COD_SPLIT', 'VENDOR_WALLET');

-- CreateEnum
CREATE TYPE "PartnerSplitStatus" AS ENUM ('PENDING_DELIVERY', 'SETTLED_VIA_PG_SPLIT', 'SETTLED_VIA_VENDOR_WALLET', 'READY_FOR_REMITTANCE', 'REMITTED', 'RTO_CHARGED', 'CANCELLED_REFUNDED');

-- CreateEnum
CREATE TYPE "CarrierPayableStatus" AS ENUM ('ACCRUED', 'NETTED_BY_CARRIER', 'SETTLED_TO_CARRIER', 'REVERSED');

-- CreateEnum
CREATE TYPE "CarrierSettlementMode" AS ENUM ('CARRIER_WALLET_AUTO', 'BANK_NEFT', 'COD_NETTED');

-- AlterEnum
ALTER TYPE "BookingChannel" ADD VALUE 'PARTNER_API';

-- AlterTable
ALTER TABLE "shipments" ADD COLUMN     "external_order_id" TEXT,
ADD COLUMN     "pickup_address_json" JSONB;

-- AlterTable
ALTER TABLE "vendor_profiles" ADD COLUMN     "pg_linked_account_id" TEXT;

-- CreateTable
CREATE TABLE "vendor_api_keys" (
    "id" UUID NOT NULL,
    "vendor_user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_webhook_configs" (
    "id" UUID NOT NULL,
    "vendor_user_id" UUID NOT NULL,
    "webhook_url" TEXT NOT NULL,
    "signing_secret_enc" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "default_pickup_address_json" JSONB,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendor_webhook_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_checkout_sessions" (
    "id" UUID NOT NULL,
    "session_token" TEXT NOT NULL,
    "vendor_user_id" UUID NOT NULL,
    "external_order_id" TEXT NOT NULL,
    "items_summary" TEXT NOT NULL,
    "goods_amount_inr" DECIMAL(12,2) NOT NULL,
    "pickup_address_json" JSONB NOT NULL,
    "customer_address_json" JSONB NOT NULL,
    "dead_weight_kg" DECIMAL(10,3) NOT NULL,
    "length_cm" DECIMAL(10,2),
    "width_cm" DECIMAL(10,2),
    "height_cm" DECIMAL(10,2),
    "piece_count" INTEGER NOT NULL DEFAULT 1,
    "declared_value_inr" DECIMAL(12,2) NOT NULL,
    "is_fragile" BOOLEAN NOT NULL DEFAULT false,
    "is_critical" BOOLEAN NOT NULL DEFAULT false,
    "is_oda_pincode" BOOLEAN NOT NULL DEFAULT false,
    "delivery_verification_mode" "DeliveryVerificationMode" NOT NULL DEFAULT 'STANDARD',
    "insurance_opted" BOOLEAN NOT NULL DEFAULT false,
    "allow_customer_option_changes" BOOLEAN NOT NULL DEFAULT true,
    "allow_prepaid" BOOLEAN NOT NULL DEFAULT true,
    "allow_cod" BOOLEAN NOT NULL DEFAULT true,
    "billing_mode" "CheckoutPaymentFlow" NOT NULL DEFAULT 'PREPAID_SPLIT',
    "return_url" TEXT,
    "cancel_url" TEXT,
    "status" "CheckoutSessionStatus" NOT NULL DEFAULT 'OPEN',
    "shipment_id" UUID,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "partner_checkout_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_settlement_batches" (
    "id" UUID NOT NULL,
    "batch_code" TEXT NOT NULL,
    "carrier_id" UUID NOT NULL,
    "settlement_mode" "CarrierSettlementMode" NOT NULL,
    "shipment_count" INTEGER NOT NULL,
    "total_carrier_payable_inr" DECIMAL(12,2) NOT NULL,
    "payment_reference" TEXT NOT NULL,
    "settled_by_admin_id" UUID NOT NULL,
    "settled_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_settlement_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_payment_splits" (
    "id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "vendor_user_id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "checkout_session_id" UUID,
    "payment_flow" "CheckoutPaymentFlow" NOT NULL,
    "split_status" "PartnerSplitStatus" NOT NULL,
    "carrier_payable_status" "CarrierPayableStatus" NOT NULL DEFAULT 'ACCRUED',
    "goods_amount_inr" DECIMAL(12,2) NOT NULL,
    "delivery_fee_inr" DECIMAL(12,2) NOT NULL,
    "total_collected_inr" DECIMAL(12,2) NOT NULL,
    "carrier_share_inr" DECIMAL(12,2) NOT NULL,
    "gst_reserve_inr" DECIMAL(12,2) NOT NULL,
    "mca_net_margin_inr" DECIMAL(12,2) NOT NULL,
    "vendor_net_payable_inr" DECIMAL(12,2) NOT NULL,
    "rto_recovery_charged_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "pg_payment_id" TEXT,
    "pg_vendor_transfer_ref" TEXT,
    "pg_platform_transfer_ref" TEXT,
    "vendor_settled_at" TIMESTAMP(3),
    "carrier_settled_at" TIMESTAMP(3),
    "carrier_settlement_ref" TEXT,
    "carrier_settlement_batch_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "partner_payment_splits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_delivery_logs" (
    "id" UUID NOT NULL,
    "vendor_user_id" UUID NOT NULL,
    "event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "target_url" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "status_code" INTEGER,
    "response_body" TEXT,
    "attempt_count" INTEGER NOT NULL DEFAULT 1,
    "delivered_at" TIMESTAMP(3),
    "failed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_delivery_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "vendor_api_keys_key_hash_key" ON "vendor_api_keys"("key_hash");

-- CreateIndex
CREATE INDEX "vendor_api_keys_vendor_user_id_is_active_idx" ON "vendor_api_keys"("vendor_user_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_webhook_configs_vendor_user_id_key" ON "vendor_webhook_configs"("vendor_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "partner_checkout_sessions_session_token_key" ON "partner_checkout_sessions"("session_token");

-- CreateIndex
CREATE UNIQUE INDEX "partner_checkout_sessions_shipment_id_key" ON "partner_checkout_sessions"("shipment_id");

-- CreateIndex
CREATE INDEX "partner_checkout_sessions_status_expires_at_idx" ON "partner_checkout_sessions"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "partner_checkout_sessions_vendor_user_id_external_order_id_key" ON "partner_checkout_sessions"("vendor_user_id", "external_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_settlement_batches_batch_code_key" ON "carrier_settlement_batches"("batch_code");

-- CreateIndex
CREATE INDEX "carrier_settlement_batches_carrier_id_created_at_idx" ON "carrier_settlement_batches"("carrier_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "partner_payment_splits_shipment_id_key" ON "partner_payment_splits"("shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "partner_payment_splits_checkout_session_id_key" ON "partner_payment_splits"("checkout_session_id");

-- CreateIndex
CREATE INDEX "partner_payment_splits_vendor_user_id_created_at_idx" ON "partner_payment_splits"("vendor_user_id", "created_at");

-- CreateIndex
CREATE INDEX "partner_payment_splits_carrier_id_carrier_payable_status_idx" ON "partner_payment_splits"("carrier_id", "carrier_payable_status");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_delivery_logs_event_id_key" ON "webhook_delivery_logs"("event_id");

-- CreateIndex
CREATE INDEX "webhook_delivery_logs_vendor_user_id_created_at_idx" ON "webhook_delivery_logs"("vendor_user_id", "created_at");

-- CreateIndex
CREATE INDEX "shipments_user_id_external_order_id_idx" ON "shipments"("user_id", "external_order_id");

-- AddForeignKey
ALTER TABLE "vendor_api_keys" ADD CONSTRAINT "vendor_api_keys_vendor_user_id_fkey" FOREIGN KEY ("vendor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_webhook_configs" ADD CONSTRAINT "vendor_webhook_configs_vendor_user_id_fkey" FOREIGN KEY ("vendor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_checkout_sessions" ADD CONSTRAINT "partner_checkout_sessions_vendor_user_id_fkey" FOREIGN KEY ("vendor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_checkout_sessions" ADD CONSTRAINT "partner_checkout_sessions_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_settlement_batches" ADD CONSTRAINT "carrier_settlement_batches_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_settlement_batches" ADD CONSTRAINT "carrier_settlement_batches_settled_by_admin_id_fkey" FOREIGN KEY ("settled_by_admin_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_payment_splits" ADD CONSTRAINT "partner_payment_splits_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_payment_splits" ADD CONSTRAINT "partner_payment_splits_vendor_user_id_fkey" FOREIGN KEY ("vendor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_payment_splits" ADD CONSTRAINT "partner_payment_splits_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_payment_splits" ADD CONSTRAINT "partner_payment_splits_checkout_session_id_fkey" FOREIGN KEY ("checkout_session_id") REFERENCES "partner_checkout_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_payment_splits" ADD CONSTRAINT "partner_payment_splits_carrier_settlement_batch_id_fkey" FOREIGN KEY ("carrier_settlement_batch_id") REFERENCES "carrier_settlement_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_delivery_logs" ADD CONSTRAINT "webhook_delivery_logs_vendor_user_id_fkey" FOREIGN KEY ("vendor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
