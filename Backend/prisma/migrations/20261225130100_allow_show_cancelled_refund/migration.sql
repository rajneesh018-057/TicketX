-- Refunds for bookings of a show an admin cancelled (phase 7).
ALTER TABLE "payments" DROP CONSTRAINT "payments_refund_reason_known";
ALTER TABLE "payments" ADD CONSTRAINT "payments_refund_reason_known"
  CHECK ("refund_reason" IN ('CUSTOMER_CANCELLED', 'BOOKING_RELEASED', 'DUPLICATE_PAYMENT', 'SHOW_CANCELLED'));
