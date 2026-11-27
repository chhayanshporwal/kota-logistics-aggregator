-- CreateEnum
CREATE TYPE "PayoutMethod" AS ENUM ('BANK_NEFT', 'WALLET_CREDIT');

-- CreateEnum
CREATE TYPE "ClaimStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'PAID');

-- CreateEnum
CREATE TYPE "ClaimReason" AS ENUM ('LOST', 'DAMAGED');

-- CreateEnum
CREATE TYPE "BulkJobStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'PARTIAL_FAILURE', 'FAILED');

-- CreateEnum
CREATE TYPE "BulkRowStatus" AS ENUM ('PENDING', 'BOOKED', 'FAILED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'COD_REMITTED';
ALTER TYPE "NotificationType" ADD VALUE 'CLAIM_UPDATE';
ALTER TYPE "NotificationType" ADD VALUE 'BULK_BOOKING_DONE';

-- AlterTable
ALTER TABLE "cod_remittances" ADD COLUMN     "deductions_json" JSONB,
ADD COLUMN     "idempotency_key" TEXT,
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "payout_method" "PayoutMethod" NOT NULL DEFAULT 'WALLET_CREDIT',
ADD COLUMN     "settled_by" UUID;

-- AlterTable
ALTER TABLE "shipments" ADD COLUMN     "carrier_cod_ref" TEXT,
ADD COLUMN     "carrier_cod_settled_at" TIMESTAMP(3),
ADD COLUMN     "carrier_cod_settled_inr" DECIMAL(12,2),
ADD COLUMN     "cod_remittance_id" UUID;

-- CreateTable
CREATE TABLE "gst_invoices" (
    "id" UUID NOT NULL,
    "invoice_number" TEXT NOT NULL,
    "shipment_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "sac_code" TEXT NOT NULL DEFAULT '996812',
    "seller_gstin" TEXT NOT NULL,
    "buyer_gstin" TEXT,
    "place_of_supply_code" TEXT NOT NULL,
    "is_intra_state" BOOLEAN NOT NULL,
    "taxable_amount_inr" DECIMAL(12,2) NOT NULL,
    "cgst_inr" DECIMAL(12,2) NOT NULL,
    "sgst_inr" DECIMAL(12,2) NOT NULL,
    "igst_inr" DECIMAL(12,2) NOT NULL,
    "total_amount_inr" DECIMAL(12,2) NOT NULL,
    "pdf_url" TEXT NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gst_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_claims" (
    "id" UUID NOT NULL,
    "claim_number" TEXT NOT NULL,
    "shipment_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "reason" "ClaimReason" NOT NULL,
    "description" TEXT NOT NULL,
    "evidence_urls_json" JSONB,
    "declared_value_inr" DECIMAL(12,2) NOT NULL,
    "claimed_amount_inr" DECIMAL(12,2) NOT NULL,
    "liability_cap_inr" DECIMAL(12,2) NOT NULL,
    "approved_amount_inr" DECIMAL(12,2),
    "status" "ClaimStatus" NOT NULL DEFAULT 'SUBMITTED',
    "idempotency_key" TEXT,
    "admin_notes" TEXT,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMP(3),
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipment_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bulk_booking_jobs" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "status" "BulkJobStatus" NOT NULL DEFAULT 'QUEUED',
    "total_rows" INTEGER NOT NULL,
    "processed_rows" INTEGER NOT NULL DEFAULT 0,
    "success_count" INTEGER NOT NULL DEFAULT 0,
    "failure_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "bulk_booking_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bulk_booking_rows" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "row_index" INTEGER NOT NULL,
    "raw_input_json" JSONB NOT NULL,
    "status" "BulkRowStatus" NOT NULL DEFAULT 'PENDING',
    "shipment_id" UUID,
    "order_number" TEXT,
    "awb_number" TEXT,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bulk_booking_rows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gst_invoices_invoice_number_key" ON "gst_invoices"("invoice_number");

-- CreateIndex
CREATE UNIQUE INDEX "gst_invoices_shipment_id_key" ON "gst_invoices"("shipment_id");

-- CreateIndex
CREATE INDEX "gst_invoices_user_id_issued_at_idx" ON "gst_invoices"("user_id", "issued_at");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_claims_claim_number_key" ON "shipment_claims"("claim_number");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_claims_shipment_id_key" ON "shipment_claims"("shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_claims_idempotency_key_key" ON "shipment_claims"("idempotency_key");

-- CreateIndex
CREATE INDEX "shipment_claims_user_id_status_idx" ON "shipment_claims"("user_id", "status");

-- CreateIndex
CREATE INDEX "shipment_claims_status_created_at_idx" ON "shipment_claims"("status", "created_at");

-- CreateIndex
CREATE INDEX "bulk_booking_jobs_user_id_created_at_idx" ON "bulk_booking_jobs"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "bulk_booking_jobs_user_id_idempotency_key_key" ON "bulk_booking_jobs"("user_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "bulk_booking_rows_job_id_status_idx" ON "bulk_booking_rows"("job_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "bulk_booking_rows_job_id_row_index_key" ON "bulk_booking_rows"("job_id", "row_index");

-- CreateIndex
CREATE UNIQUE INDEX "cod_remittances_batch_code_key" ON "cod_remittances"("batch_code");

-- CreateIndex
CREATE UNIQUE INDEX "cod_remittances_idempotency_key_key" ON "cod_remittances"("idempotency_key");

-- CreateIndex
CREATE INDEX "cod_remittances_vendor_id_status_idx" ON "cod_remittances"("vendor_id", "status");

-- CreateIndex
CREATE INDEX "shipments_cod_remittance_id_idx" ON "shipments"("cod_remittance_id");

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_cod_remittance_id_fkey" FOREIGN KEY ("cod_remittance_id") REFERENCES "cod_remittances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_remittances" ADD CONSTRAINT "cod_remittances_settled_by_fkey" FOREIGN KEY ("settled_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gst_invoices" ADD CONSTRAINT "gst_invoices_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gst_invoices" ADD CONSTRAINT "gst_invoices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_claims" ADD CONSTRAINT "shipment_claims_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_claims" ADD CONSTRAINT "shipment_claims_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_claims" ADD CONSTRAINT "shipment_claims_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_claims" ADD CONSTRAINT "shipment_claims_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bulk_booking_jobs" ADD CONSTRAINT "bulk_booking_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bulk_booking_rows" ADD CONSTRAINT "bulk_booking_rows_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "bulk_booking_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- CreateSequence (concurrency-safe sequential GST invoice numbering)
CREATE SEQUENCE IF NOT EXISTS "gst_invoice_seq" START WITH 1 INCREMENT BY 1;
