/**
 * Settling payments left open (phase 6).
 *
 * A payment stays PROCESSING until the browser reports back: Checkout's result
 * (Razorpay) or the charge's reply (simulated gateway). If that never arrives
 * (the tab was closed, the reply was lost, the network failed), money may have
 * been taken with the booking never confirmed. This loop finds payments open
 * for config.payments.stuckAfterMs and asks the gateway about each one
 * (paymentService.reconcilePayment): money that came in confirms the booking,
 * or is refunded if the hold is gone; a payment that was never paid is
 * eventually closed.
 *
 * Safe with several servers and with the customer's own request arriving at
 * the same moment: settling locks the booking and payment rows, and closing an
 * unpaid payment only happens if it is still open.
 */
const config = require('../config');
const { prisma } = require('../db/prisma');
const { reconcilePayment } = require('../services/paymentService');

/** Checks up to `limit` payments open for at least `olderThanMs`, least recently checked first. */
async function reconcileOpenPayments({ olderThanMs = config.payments.stuckAfterMs, limit = 50, now = new Date() } = {}) {
  const open = await prisma.payment.findMany({
    where: { status: 'PROCESSING', updatedAt: { lt: new Date(now.getTime() - olderThanMs) } },
    orderBy: { updatedAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  const outcomes = {};
  for (const { id } of open) {
    let outcome;
    try {
      outcome = await reconcilePayment(id, { now });
    } catch (err) {
      // The gateway couldn't be asked: the payment stays open and is checked again next time.
      console.error(`[reconcile] payment ${id}: could not check with the gateway, will retry: ${err.message}`);
      outcome = 'error';
    }
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  return outcomes;
}

/** Runs reconcileOpenPayments every `everyMs`. Returns a function that stops it. */
function startPaymentReconciler({ everyMs = config.payments.reconcileEveryMs } = {}) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const { confirmed = 0, refunded = 0, abandoned = 0 } = await reconcileOpenPayments();
      if (confirmed || refunded || abandoned) {
        console.log(`[reconcile] payments left open: ${confirmed} confirmed, ${refunded} refunded, ${abandoned} closed unpaid`);
      }
    } catch (err) {
      console.error(`[reconcile] ${err.message}`);
    } finally {
      running = false;
    }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { reconcileOpenPayments, startPaymentReconciler };
