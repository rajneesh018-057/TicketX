-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "refund_reason" TEXT,
ADD COLUMN     "refunded_at" TIMESTAMPTZ;

-- CreateIndex
CREATE INDEX "payments_status_updated_at_idx" ON "payments"("status", "updated_at");



-- ---------------------------------------------------------------------------
-- Hand-written (not expressible in schema.prisma)
-- ---------------------------------------------------------------------------

-- Until now a refund only happened when a hold was released while its
-- customer was paying.
UPDATE "payments"
SET "refund_reason" = 'BOOKING_RELEASED', "refunded_at" = "updated_at"
WHERE "status" = 'REFUNDED';

ALTER TABLE "payments"
  DROP CONSTRAINT "payments_charge_matches_status",
  -- A charge id exactly when money moved, including while it is owed back.
  ADD CONSTRAINT "payments_charge_matches_status"
    CHECK (("charge_id" IS NOT NULL) = ("status" IN ('SUCCEEDED', 'REFUNDING', 'REFUNDED'))),
  -- Every refund says why, from the moment it is owed.
  ADD CONSTRAINT "payments_refund_reason_matches_status"
    CHECK (("refund_reason" IS NOT NULL) = ("status" IN ('REFUNDING', 'REFUNDED'))),
  ADD CONSTRAINT "payments_refund_reason_known"
    CHECK ("refund_reason" IN ('CUSTOMER_CANCELLED', 'BOOKING_RELEASED', 'DUPLICATE_PAYMENT')),
  ADD CONSTRAINT "payments_refunded_at_matches_status"
    CHECK (("refunded_at" IS NOT NULL) = ("status" = 'REFUNDED'));
