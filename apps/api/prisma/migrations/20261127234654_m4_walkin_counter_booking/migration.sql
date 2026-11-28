-- CreateEnum
CREATE TYPE "BookingChannel" AS ENUM ('PORTAL', 'BULK_CSV', 'HUB_COUNTER');

-- CreateEnum
CREATE TYPE "CounterPaymentMode" AS ENUM ('CASH', 'UPI', 'CARD');

-- AlterTable
ALTER TABLE "shipments" ADD COLUMN     "booked_by_staff_id" UUID,
ADD COLUMN     "booking_channel" "BookingChannel" NOT NULL DEFAULT 'PORTAL',
ADD COLUMN     "counter_payment_mode" "CounterPaymentMode",
ADD COLUMN     "counter_payment_ref" TEXT;

-- CreateIndex
CREATE INDEX "shipments_booking_channel_created_at_idx" ON "shipments"("booking_channel", "created_at");

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_booked_by_staff_id_fkey" FOREIGN KEY ("booked_by_staff_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
