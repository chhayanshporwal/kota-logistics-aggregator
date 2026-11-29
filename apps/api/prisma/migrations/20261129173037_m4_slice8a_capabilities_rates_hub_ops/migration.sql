-- CreateEnum
CREATE TYPE "DeliveryVerificationMode" AS ENUM ('STANDARD', 'OTP_VERIFIED', 'SIGNATURE_PHOTO_POD');

-- AlterTable
ALTER TABLE "carrier_configs" ADD COLUMN     "critical_security_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "docket_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "fragile_handling_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "fuel_surcharge_pct" DECIMAL(5,2) NOT NULL DEFAULT 0,
ADD COLUMN     "insurance_available" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "insurance_min_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 50.00,
ADD COLUMN     "insurance_rate_pct" DECIMAL(5,2) NOT NULL DEFAULT 1.00,
ADD COLUMN     "max_insured_value_inr" DECIMAL(12,2) NOT NULL DEFAULT 100000.00,
ADD COLUMN     "max_weight_kg" DECIMAL(10,2),
ADD COLUMN     "oda_surcharge_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "otp_pod_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "oversize_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "oversize_threshold_cm" INTEGER NOT NULL DEFAULT 120,
ADD COLUMN     "supports_critical_cargo" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "supports_fragile" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "supports_multi_piece" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "supports_oda" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "supports_otp_pod" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "supports_oversize" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "supports_signature_photo_pod" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "shipments" ADD COLUMN     "delivery_verification_mode" "DeliveryVerificationMode" NOT NULL DEFAULT 'STANDARD',
ADD COLUMN     "docket_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "fuel_surcharge_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "handling_security_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "hub_bin_location" TEXT,
ADD COLUMN     "insurance_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "insurance_opted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "insured_value_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "is_critical" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "is_fragile" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "is_oda_pincode" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "oda_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "oversize_fee_inr" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "piece_count" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "special_handling_notes" TEXT,
ADD COLUMN     "tamper_evident_seal_no" TEXT;

-- CreateIndex
CREATE INDEX "shipments_carrier_id_canonical_status_idx" ON "shipments"("carrier_id", "canonical_status");
