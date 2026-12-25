-- A cancelled show is off sale; its bookings were cancelled and refunded (phase 7).
ALTER TABLE "shows" ADD COLUMN "cancelled_at" TIMESTAMPTZ;
ALTER TABLE "shows" ADD COLUMN "cancel_reason" TEXT;
