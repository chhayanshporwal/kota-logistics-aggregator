-- CreateEnum
CREATE TYPE "DiscrepancyStatus" AS ENUM ('OPEN', 'ACCEPTED', 'DISPUTED', 'RESOLVED_UPHELD', 'RESOLVED_WAIVED');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('WEIGHT_DISCREPANCY', 'NDR_OPEN', 'WEBHOOK_DLQ', 'RTO_CHARGED');

-- AlterTable
ALTER TABLE "hub_manifests" ADD COLUMN     "pickup_token" TEXT;

-- AlterTable
ALTER TABLE "ndr_cases" ADD COLUMN     "updated_phone" TEXT;

-- AlterTable
ALTER TABLE "shipments" ADD COLUMN     "cod_fee_inr" DECIMAL(12,2),
ADD COLUMN     "external_label_ref" TEXT,
ADD COLUMN     "is_external_return" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "last_tracked_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "weight_discrepancies" (
    "id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "declared_weight_kg" DECIMAL(10,3) NOT NULL,
    "actual_weight_kg" DECIMAL(10,3) NOT NULL,
    "declared_chargeable_kg" DECIMAL(10,3) NOT NULL,
    "actual_chargeable_kg" DECIMAL(10,3) NOT NULL,
    "differential_inr" DECIMAL(12,2) NOT NULL,
    "status" "DiscrepancyStatus" NOT NULL DEFAULT 'OPEN',
    "dispute_deadline_at" TIMESTAMP(3) NOT NULL,
    "dispute_reason" TEXT,
    "resolution_notes" TEXT,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "weight_discrepancies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "target_role" "UserRole",
    "type" "NotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "reference_id" TEXT,
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "weight_discrepancies_shipment_id_key" ON "weight_discrepancies"("shipment_id");

-- CreateIndex
CREATE INDEX "weight_discrepancies_user_id_status_idx" ON "weight_discrepancies"("user_id", "status");

-- CreateIndex
CREATE INDEX "notifications_user_id_is_read_idx" ON "notifications"("user_id", "is_read");

-- CreateIndex
CREATE INDEX "notifications_target_role_is_read_idx" ON "notifications"("target_role", "is_read");

-- CreateIndex
CREATE INDEX "shipments_last_tracked_at_idx" ON "shipments"("last_tracked_at");

-- AddForeignKey
ALTER TABLE "weight_discrepancies" ADD CONSTRAINT "weight_discrepancies_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "weight_discrepancies" ADD CONSTRAINT "weight_discrepancies_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "weight_discrepancies" ADD CONSTRAINT "weight_discrepancies_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
