-- AlterTable
ALTER TABLE "shipments" ADD COLUMN     "idempotency_key" TEXT,
ADD COLUMN     "routing_code" TEXT,
ADD COLUMN     "service_type" "ServiceType" NOT NULL DEFAULT 'SURFACE';

-- CreateIndex
CREATE UNIQUE INDEX "shipments_user_id_idempotency_key_key" ON "shipments"("user_id", "idempotency_key");
