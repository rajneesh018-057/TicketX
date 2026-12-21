-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PROCESSING', 'SUCCEEDED', 'FAILED', 'REFUNDED');

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "order_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PROCESSING',
    "charge_id" TEXT,
    "refund_id" TEXT,
    "failure_code" TEXT,
    "failure_message" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sim_gateway_charges" (
    "id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "refund_id" TEXT,
    "refunded_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sim_gateway_charges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payments_order_id_key" ON "payments"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_charge_id_key" ON "payments"("charge_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_refund_id_key" ON "payments"("refund_id");

-- CreateIndex
CREATE INDEX "payments_booking_id_idx" ON "payments"("booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_user_id_idempotency_key_key" ON "payments"("user_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "sim_gateway_charges_idempotency_key_key" ON "sim_gateway_charges"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "sim_gateway_charges_refund_id_key" ON "sim_gateway_charges"("refund_id");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Hand-written (not expressible in schema.prisma)
-- ---------------------------------------------------------------------------

-- THE double-charge guarantee: a booking has at most one successful (kept)
-- payment. Two payments racing for the same booking, even with different
-- idempotency keys, can't both be recorded as SUCCEEDED; the loser is refunded.
CREATE UNIQUE INDEX "payments_one_success_per_booking"
  ON "payments" ("booking_id") WHERE "status" = 'SUCCEEDED';

ALTER TABLE "payments"
  ADD CONSTRAINT "payments_provider_known" CHECK ("provider" IN ('razorpay', 'simulated')),
  ADD CONSTRAINT "payments_amount_minor_positive" CHECK ("amount_minor" > 0),
  ADD CONSTRAINT "payments_idempotency_key_length" CHECK (char_length("idempotency_key") BETWEEN 8 AND 255),
  -- A charge id exactly when money moved; a refund id only on a refunded payment.
  ADD CONSTRAINT "payments_charge_matches_status" CHECK (("charge_id" IS NOT NULL) = ("status" IN ('SUCCEEDED', 'REFUNDED'))),
  ADD CONSTRAINT "payments_refund_matches_status" CHECK (("refund_id" IS NOT NULL) = ("status" = 'REFUNDED'));

ALTER TABLE "sim_gateway_charges"
  ADD CONSTRAINT "sim_gateway_charges_amount_minor_positive" CHECK ("amount_minor" > 0);

-- Keep new tables away from Supabase's public Data API (see add_auth migration).
ALTER TABLE "payments"            ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sim_gateway_charges" ENABLE ROW LEVEL SECURITY;
