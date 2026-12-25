/**
 * Refunds (phase 5).
 *
 * Giving money back touches two systems that can't share a transaction: our
 * database and the payment gateway (Razorpay, or the simulated one). So a
 * refund happens in two steps, in this order:
 *
 *   1. In the same database transaction that cancels the booking (or finds it
 *      can't be confirmed), the payment is marked REFUNDING with a reason.
 *      From then on the refund is owed, and that can't be lost.
 *   2. issueRefund asks the gateway to refund, then marks the payment REFUNDED.
 *
 * If step 2 fails (gateway down, server crash), the payment stays REFUNDING
 * and the retry loop below tries again every minute until it goes through.
 * Retrying is safe: a payment can be refunded in full only once, so a second
 * try is refused by Razorpay, and then the refund the earlier try made is
 * looked up and recorded instead. The simulated gateway answers a second try
 * with the first refund.
 */
const { prisma } = require('../db/prisma');
const razorpay = require('./razorpay');
const gateway = require('./gateway');

const REFUND_REASONS = {
  CUSTOMER_CANCELLED: 'CUSTOMER_CANCELLED',
  BOOKING_RELEASED: 'BOOKING_RELEASED',
  DUPLICATE_PAYMENT: 'DUPLICATE_PAYMENT',
  SHOW_CANCELLED: 'SHOW_CANCELLED',
};

/** Refunds a REFUNDING payment in full and records it. Returns the payment as it is now. */
async function issueRefund(paymentId) {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment) throw new Error(`payment ${paymentId} does not exist`);
  if (payment.status === 'REFUNDED') return payment;
  if (payment.status !== 'REFUNDING') throw new Error(`payment ${paymentId} is ${payment.status}, not REFUNDING`);

  const refund = payment.provider === 'simulated' ? await refundSimulated(payment) : await refundOnce(payment);
  // Only from REFUNDING: two tries finishing together record the refund once.
  const [done] = await prisma.payment.updateManyAndReturn({
    where: { id: paymentId, status: 'REFUNDING' },
    data: { status: 'REFUNDED', refundId: refund.id, refundedAt: new Date() },
  });
  return done ?? prisma.payment.findUnique({ where: { id: paymentId } });
}

async function refundSimulated(payment) {
  const { refundId } = await gateway.refund({ chargeId: payment.chargeId });
  return { id: refundId };
}

async function refundOnce(payment) {
  try {
    return await razorpay.refundPayment(payment.chargeId, {
      bookingId: payment.bookingId,
      paymentId: payment.id,
      reason: payment.refundReason,
    });
  } catch (err) {
    if (!(err instanceof razorpay.RazorpayError) || err.kind !== 'rejected') throw err;
    // Maybe an earlier try went through and only its answer was lost.
    const earlier = (await razorpay.fetchPaymentRefunds(payment.chargeId)).find(
      (r) => r.status !== 'failed' && r.amount === payment.amountMinor,
    );
    if (earlier) return earlier;
    throw err;
  }
}

/** issueRefund that never throws: failures are logged and left for the retry loop. */
async function tryRefund(paymentId) {
  try {
    return await issueRefund(paymentId);
  } catch (err) {
    console.error(`[refunds] REFUND OWED: payment ${paymentId} not refunded yet, will retry: ${err.message}`);
    return null;
  }
}

/** Retries refunds that have been owed for a while (not ones a request is working on right now). */
async function retryOwedRefunds({ olderThanMs = 30_000, limit = 20 } = {}) {
  const owed = await prisma.payment.findMany({
    where: { status: 'REFUNDING', updatedAt: { lt: new Date(Date.now() - olderThanMs) } },
    orderBy: { updatedAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  let refunded = 0;
  for (const { id } of owed) if ((await tryRefund(id))?.status === 'REFUNDED') refunded++;
  return { owed: owed.length, refunded };
}

/** Runs retryOwedRefunds every `everyMs`. Returns a function that stops it. */
function startRefundRetries({ everyMs = 60_000 } = {}) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const { refunded } = await retryOwedRefunds();
      if (refunded) console.log(`[refunds] retried and refunded ${refunded} payment(s)`);
    } catch (err) {
      console.error(`[refunds] retry loop: ${err.message}`);
    } finally {
      running = false;
    }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { REFUND_REASONS, issueRefund, tryRefund, retryOwedRefunds, startRefundRetries };
