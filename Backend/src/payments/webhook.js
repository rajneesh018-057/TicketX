/**
 * Razorpay webhooks (phase 6).
 *
 * Razorpay calls POST /api/webhooks/razorpay when something happens to a
 * payment, whether or not the customer's browser is still open. So a booking
 * paid for in a tab that was then closed is confirmed within seconds, instead
 * of waiting for the reconcile loop (payments/reconcile.js), which stays as the
 * fallback for webhooks that never arrive.
 *
 * Set up in the Razorpay Dashboard: Account & Settings > Webhooks > Add new.
 *   URL     https://<your server>/api/webhooks/razorpay   (must be public: use a tunnel locally)
 *   Secret  any random string; put the same one in RAZORPAY_WEBHOOK_SECRET
 *   Events  payment.authorized, payment.captured, order.paid (refund.failed is logged)
 *
 * Trust: the X-Razorpay-Signature header is an HMAC-SHA256 of the raw body with
 * that secret, so a request without a valid one is refused. Even then the body
 * only says which order to look at: the payment's amount and status are asked
 * of Razorpay's API, and it is settled by paymentService.reconcilePayment, the
 * same way as every other payment. Webhooks can arrive late, twice or out of
 * order; settling is safe to repeat, so that doesn't matter.
 */
const crypto = require('crypto');
const config = require('../config');
const { prisma } = require('../db/prisma');
const { reconcilePayment } = require('../services/paymentService');

// Events that mean money may have come in for an order.
const PAYMENT_EVENTS = new Set(['payment.authorized', 'payment.captured', 'order.paid']);

function isValidWebhookSignature(rawBody, signature) {
  const secret = config.payments.razorpay.webhookSecret;
  if (!secret || typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

/**
 * Handles one verified webhook event. Returns what was done, for the log and
 * the response. Throws if Razorpay couldn't be asked, so the webhook is
 * answered with an error and Razorpay sends it again later.
 */
async function handleRazorpayEvent(event) {
  const name = event?.event;
  if (name === 'refund.failed') {
    const refund = event.payload?.refund?.entity;
    console.error(`[webhook] Razorpay refund ${refund?.id} of payment ${refund?.payment_id} FAILED: needs a person to check`);
    return 'logged';
  }
  if (!PAYMENT_EVENTS.has(name)) return 'ignored';

  const orderId = event.payload?.payment?.entity?.order_id ?? event.payload?.order?.entity?.id;
  if (typeof orderId !== 'string') return 'ignored';
  const payment = await prisma.payment.findUnique({ where: { orderId }, select: { id: true } });
  // Not one of ours (another app on the same Razorpay account, or a deleted test payment).
  if (!payment) return 'unknown order';
  return reconcilePayment(payment.id);
}

module.exports = { isValidWebhookSignature, handleRazorpayEvent };
