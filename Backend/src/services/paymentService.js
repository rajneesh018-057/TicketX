/**
 * Paying for a hold (phase 5). PAYMENT_GATEWAY picks the gateway:
 *
 *   razorpay (Standard Web Checkout):
 *     startPayment   - creates (or reuses) the Razorpay order for a PENDING booking
 *                      and returns what the browser needs to open Checkout.
 *     confirmPayment - takes what Checkout returned, checks it with Razorpay, and
 *                      confirms the booking: seats become BOOKED.
 *
 *   simulated (payments/gateway.js, no account or real money; for tests):
 *     startPayment     - creates (or reuses) the open payment for a PENDING booking.
 *     chargeSimulated  - charges it with a test token, then confirms the booking.
 *
 * Both end in settle(), so confirming, refunding a payment that arrives too late,
 * and the locking below work the same for either gateway.
 *
 * Phase 6: reconcilePayment settles a payment left open (a lost reply, a closed
 * tab) by asking the gateway whether money came in (see payments/reconcile.js).
 *
 * Safety:
 *   - Idempotency-Key: repeating a start request returns the same payment.
 *   - One open order per booking: a second tab or click reuses it.
 *   - The booking row is locked (FOR UPDATE) while confirming, like cancelling,
 *     so a payment and a cancel can't both win. If the money arrives for a
 *     booking that was cancelled (or already paid) in the meantime, it is
 *     refunded at once, through payments/refunds.js like every refund.
 *   - The payment row is locked too, so the same payment confirmed twice at
 *     once is settled once.
 *   - The database allows one SUCCEEDED payment per booking.
 */
const crypto = require('crypto');
const { prisma, isUniqueViolation } = require('../db/prisma');
const config = require('../config');
const { AppError, notFound, conflict } = require('../utils/errors');
const razorpay = require('../payments/razorpay');
const gateway = require('../payments/gateway');
const { REFUND_REASONS, tryRefund } = require('../payments/refunds');
const { broadcastSeats } = require('../realtime/socket');
const { getBooking } = require('./bookingService');

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

const requestHash = (bookingId) => crypto.createHash('sha256').update(`start-payment|${bookingId}`).digest('hex');

function requireGateway(name) {
  if (config.payments.gateway !== name) {
    throw new AppError(409, 'WRONG_GATEWAY', `This server takes payments through ${config.payments.gateway}, not ${name}`);
  }
}

const providerDown = (err) =>
  new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider could not be reached. Try again in a moment.', {
    retryable: err.kind === 'unavailable',
  });

const paymentView = (p) => ({ id: p.id, status: p.status, amountMinor: p.amountMinor, currency: p.currency, orderId: p.orderId });

/** What the browser needs to pay: Razorpay Checkout's options, or the simulated gateway's test tokens. */
function checkoutFor(payment, booking) {
  const common = {
    provider: payment.provider,
    amount: payment.amountMinor,
    currency: payment.currency,
    name: 'TicketX',
    description: `${booking.show.title}: ${booking.seats.map((s) => s.label).join(', ')}`,
  };
  const checkout =
    payment.provider === 'simulated'
      ? { ...common, paymentId: payment.id, testTokens: [...gateway.TEST_TOKENS] }
      : { ...common, key: razorpay.keyId(), orderId: payment.orderId };
  return { payment: paymentView(payment), checkout };
}

/** The answer to a request repeated with the same Idempotency-Key. */
async function replay(payment, hash) {
  if (payment.requestHash !== hash) {
    throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different payment');
  }
  if (payment.status === 'FAILED') throw failedAnswer(payment);
  if (payment.provider === 'razorpay' && !payment.orderId) throw conflict('PAYMENT_IN_PROGRESS', 'This payment is still being set up. Try again in a moment.');
  return checkoutFor(payment, await getBooking({ bookingId: payment.bookingId, userId: payment.userId }));
}

async function startPayment({ bookingId, userId, idempotencyKey }) {
  const provider = config.payments.gateway;
  const hash = requestHash(bookingId);

  const byKey = await prisma.payment.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
  if (byKey) return replay(byKey, hash);

  const booking = await getBooking({ bookingId, userId }); // 404 if it isn't this user's
  const closed = closedBookingError(booking);
  if (closed) throw closed;

  // A second tab or a new click: keep paying the payment that's already open.
  // (A simulated one may have been charged with its reply lost: paying it again
  // finds that charge instead of making a second.)
  const open = await prisma.payment.findFirst({
    where: { bookingId, provider, status: 'PROCESSING', ...(provider === 'razorpay' && { orderId: { not: null } }) },
    orderBy: { createdAt: 'desc' },
  });
  if (open) return checkoutFor(open, booking);

  let payment;
  try {
    payment = await prisma.payment.create({
      data: {
        bookingId,
        userId,
        provider,
        idempotencyKey,
        requestHash: hash,
        amountMinor: booking.amountMinor,
        currency: booking.currency,
      },
    });
  } catch (err) {
    // The same key at the same moment: answer like a repeat.
    if (!isUniqueViolation(err)) throw err;
    return replay(await prisma.payment.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } }), hash);
  }
  if (provider === 'simulated') return checkoutFor(payment, booking);

  let order;
  try {
    order = await razorpay.createOrder({
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      receipt: payment.id, // 36 characters; Razorpay allows 40
      notes: { bookingId, paymentId: payment.id },
    });
  } catch (err) {
    if (!(err instanceof razorpay.RazorpayError)) throw err;
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'FAILED', failureCode: err.code, failureMessage: 'The payment provider could not be reached. Try again.' },
    });
    console.error(`[payments] order for booking ${bookingId} failed: ${err.status} ${err.code} ${err.message}`);
    throw providerDown(err);
  }

  payment = await prisma.payment.update({ where: { id: payment.id }, data: { orderId: order.id } });
  return checkoutFor(payment, booking);
}

/**
 * Called with what Checkout gave the browser. Never trusts it alone: the
 * signature proves it came from Razorpay, and Razorpay is asked for the
 * payment's real amount and status before anything is confirmed.
 */
async function confirmPayment({ bookingId, userId, orderId, paymentId, signature }) {
  requireGateway('razorpay');
  const payment = await prisma.payment.findUnique({ where: { orderId } });
  if (!payment || payment.userId !== userId || payment.bookingId !== bookingId) throw notFound('Payment');

  // A payment closed as abandoned can still be paid in a Checkout window left
  // open: that money is checked and settled (refunded, as the hold is gone).
  if (payment.status !== 'PROCESSING' && payment.failureCode !== ABANDONED) return answerRepeat(payment, paymentId);

  if (!razorpay.isValidSignature({ orderId, paymentId, signature })) {
    throw new AppError(400, 'INVALID_SIGNATURE', 'The payment confirmation is not valid');
  }

  let rp;
  try {
    rp = await captureIfAuthorized(await razorpay.fetchPayment(paymentId), payment);
  } catch (err) {
    if (!(err instanceof razorpay.RazorpayError)) throw err;
    console.error(`[payments] checking ${paymentId} failed: ${err.status} ${err.code} ${err.message}`);
    if (err.kind === 'rejected') throw new AppError(400, 'INVALID_PAYMENT', 'Razorpay has no such payment for this order');
    throw providerDown(err);
  }
  if (rp.order_id !== orderId || rp.amount !== payment.amountMinor || rp.currency !== payment.currency) {
    console.error(`[payments] ${paymentId} does not match payment ${payment.id} (order, amount or currency)`);
    throw conflict('PAYMENT_MISMATCH', 'This payment does not match the booking');
  }
  if (rp.status !== 'captured') {
    // e.g. "failed": the order stays open, and Checkout lets the customer try again.
    throw new AppError(402, 'PAYMENT_NOT_COMPLETED', 'The payment did not go through. Try again.', { status: rp.status });
  }

  return settle(payment, paymentId);
}

/** Captures a Razorpay payment that is only authorized (when the account doesn't capture automatically). */
function captureIfAuthorized(rp, payment) {
  if (rp.status !== 'authorized') return rp;
  return razorpay.capturePayment(rp.id, payment.amountMinor, payment.currency).catch((err) => {
    // Refused: maybe a confirmation running at the same moment captured it first.
    if (err instanceof razorpay.RazorpayError && err.kind === 'rejected') return razorpay.fetchPayment(rp.id);
    throw err;
  });
}

/** Why a booking can't be paid for, or null if it can. */
function closedBookingError(booking) {
  if (booking.show.cancelledAt) return conflict('SHOW_CANCELLED', 'This show was cancelled');
  if (booking.status === 'CONFIRMED') return conflict('ALREADY_PAID', 'This booking is already paid for');
  if (booking.status === 'EXPIRED' || booking.holdExpired) {
    return conflict('HOLD_EXPIRED', 'This hold ran out and its seats were released. Hold the seats again to pay.');
  }
  if (booking.status !== 'PENDING') return conflict('BOOKING_NOT_PAYABLE', 'This booking was released. Hold the seats again to pay.');
  return null;
}

/** The error for a payment that was taken but had to be given back before the booking was confirmed. */
function refundedInstead(payment) {
  const refunding = payment.status === 'REFUNDING';
  const details = { paymentId: payment.id, refund: refunding ? 'PENDING' : 'ISSUED' };
  if (payment.refundReason === REFUND_REASONS.DUPLICATE_PAYMENT) {
    return conflict(
      'ALREADY_PAID_REFUNDED',
      `This booking was already paid for, so this second payment ${refunding ? 'is being' : 'was'} refunded.`,
      details,
    );
  }
  return conflict(
    'BOOKING_RELEASED_REFUNDED',
    `The hold on these seats ended before the payment completed, so the payment ${refunding ? 'is being' : 'was'} refunded.`,
    details,
  );
}

/**
 * The answer to a confirmation for a payment that is no longer PROCESSING:
 * the same confirmation sent again (a retry, a second tab) gets the same answer.
 */
async function answerRepeat(payment, chargeId) {
  if (payment.chargeId !== chargeId) throw conflict('PAYMENT_CLOSED', 'This payment is already closed');
  const paidThenCancelled = payment.refundReason === REFUND_REASONS.CUSTOMER_CANCELLED;
  if (payment.status === 'SUCCEEDED' || paidThenCancelled) {
    return { booking: await getBooking({ bookingId: payment.bookingId, userId: payment.userId }) };
  }
  throw refundedInstead(payment);
}

/**
 * Money is in: chargeId is the gateway's id for it (Razorpay: "pay_...").
 * Confirm the booking, or refund the money if the booking can no longer be confirmed.
 */
async function settle(payment, chargeId) {
  const outcome = await prisma.$transaction(async (tx) => {
    // Lock order everywhere: the booking, then its payment.
    const [row] = await tx.$queryRaw`
      SELECT status::text AS status, show_id AS "showId"
      FROM bookings WHERE id = ${payment.bookingId}::uuid
      FOR UPDATE`;
    // The same payment confirmed twice at once (a retried request, two tabs):
    // only the first gets past here, the other answers like a repeat.
    // FAILED gets past too: a simulated payment that one request saw declined
    // can still have been charged by another request sent with a good token at
    // the same moment, and a payment closed as abandoned can still be paid in
    // a Checkout window left open. Money that came in is never ignored.
    const [current] = await tx.$queryRaw`SELECT status::text AS status FROM payments WHERE id = ${payment.id}::uuid FOR UPDATE`;
    if (current.status !== 'PROCESSING' && current.status !== 'FAILED') return { repeat: true };
    const charged = { chargeId, failureCode: null, failureMessage: null };

    if (row.status !== 'PENDING') {
      // Released, expired, or paid by another payment, while the customer was paying:
      // record that the money is owed back before asking the gateway for it.
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: 'REFUNDING',
          ...charged,
          refundReason: row.status === 'CONFIRMED' ? REFUND_REASONS.DUPLICATE_PAYMENT : REFUND_REASONS.BOOKING_RELEASED,
        },
      });
      return { confirmed: false };
    }

    const seats = await tx.bookingSeat.findMany({ where: { bookingId: payment.bookingId, active: true }, select: { seatId: true } });
    const seatIds = seats.map((s) => s.seatId).sort((a, b) => a - b);
    await tx.seat.updateMany({ where: { id: { in: seatIds } }, data: { status: 'BOOKED' } });
    await tx.booking.update({ where: { id: payment.bookingId }, data: { status: 'CONFIRMED' } });
    await tx.payment.update({ where: { id: payment.id }, data: { status: 'SUCCEEDED', ...charged } });
    return { confirmed: true, showId: row.showId, seatIds };
  }, TX_OPTIONS);

  if (outcome.repeat) return answerRepeat(await prisma.payment.findUnique({ where: { id: payment.id } }), chargeId);
  if (outcome.confirmed) {
    broadcastSeats(outcome.showId, outcome.seatIds, 'BOOKED');
    return { booking: await getBooking({ bookingId: payment.bookingId, userId: payment.userId }) };
  }

  // tryRefund never throws: if the gateway can't be reached, the payment stays
  // REFUNDING and the retry loop finishes the refund.
  const now = (await tryRefund(payment.id)) ?? (await prisma.payment.findUnique({ where: { id: payment.id } }));
  throw refundedInstead(now);
}

// failureCode of a payment closed by reconcilePayment: never paid, and its hold is gone.
const ABANDONED = 'abandoned';

// Simulated gateway refusals that trying again won't fix (the rest: the gateway was down).
const DECLINED = new Set(['card_declined', 'insufficient_funds', 'invalid_token', 'idempotency_key_reused']);

/** The answer for a payment that went nowhere: nothing was charged. Paying again needs a new payment. */
function failedAnswer(payment) {
  if (payment.failureCode === ABANDONED) return conflict('PAYMENT_ABANDONED', payment.failureMessage);
  if (DECLINED.has(payment.failureCode)) {
    return new AppError(402, 'PAYMENT_DECLINED', payment.failureMessage, { retryable: false });
  }
  return new AppError(502, 'PAYMENT_PROVIDER_ERROR', payment.failureMessage ?? 'The payment could not be started', { retryable: true });
}

/**
 * Pays a simulated payment with a test token, the stand-in for what a real
 * provider's card form hands back (see payments/gateway.js), then confirms the
 * booking like confirmPayment does.
 *
 * Safe to repeat: the payment's own id is the gateway's idempotency key, so
 * however often it is sent, the payment is charged at most once. That is how
 * a lost reply is recovered: send the same request again.
 */
async function chargeSimulated({ bookingId, userId, paymentId, token }) {
  requireGateway('simulated');
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.userId !== userId || payment.bookingId !== bookingId || payment.provider !== 'simulated') {
    throw notFound('Payment');
  }
  if (payment.status === 'FAILED') throw failedAnswer(payment);
  if (payment.status !== 'PROCESSING') return answerRepeat(payment, payment.chargeId);

  const booking = await getBooking({ bookingId, userId });
  if (booking.status !== 'PENDING' || booking.holdExpired) {
    // Take no money for a hold that's gone. But an earlier try may have been
    // charged with only its reply lost: that money is settled (and refunded if
    // the booking can't take it).
    const earlier = await gateway.findCharge(payment.id);
    if (earlier) return settle(payment, earlier.chargeId);
    throw closedBookingError(booking);
  }

  let charge;
  try {
    charge = await gateway.charge({ amountMinor: payment.amountMinor, currency: payment.currency, token, idempotencyKey: payment.id });
  } catch (err) {
    if (!(err instanceof gateway.GatewayError)) throw err;
    if (err.kind === 'unknown') {
      // Maybe charged, maybe not. The payment stays PROCESSING; repeating this request finds out.
      console.error(`[payments] no reply charging payment ${payment.id}: ${err.code}`);
      throw new AppError(502, 'PAYMENT_OUTCOME_UNKNOWN', 'We could not tell if the payment went through. Try again: you will not be charged twice.', {
        retryable: true,
      });
    }
    // Declined, or the gateway is down: nothing was charged.
    const failed = { status: 'FAILED', failureCode: err.code, failureMessage: err.message };
    await prisma.payment.updateMany({ where: { id: payment.id, status: 'PROCESSING' }, data: failed });
    throw failedAnswer(failed);
  }
  return settle(payment, charge.chargeId);
}

/**
 * The gateway's id for money paid into this payment, or null if none came in.
 * Throws GatewayError or RazorpayError if the gateway can't be asked right now.
 */
async function moneyIn(payment) {
  if (payment.provider === 'simulated') return (await gateway.findCharge(payment.id))?.chargeId ?? null;
  if (!payment.orderId) return null; // the order was never created: nothing could be paid
  const attempts = await razorpay.fetchOrderPayments(payment.orderId);
  const paid = attempts.find((rp) => rp.status === 'captured') ?? attempts.find((rp) => rp.status === 'authorized');
  if (!paid) return null;
  const rp = await captureIfAuthorized(paid, payment);
  if (rp.status !== 'captured') return null;
  if (rp.amount !== payment.amountMinor || rp.currency !== payment.currency) {
    // Money is there but not what we expected: never close this payment as
    // unpaid. It stays open, and is reported every time it is checked.
    throw new Error(`${rp.id} on order ${payment.orderId} does not match the payment's amount or currency: needs a person to check`);
  }
  return rp.id;
}

/**
 * Settles a payment left open (PROCESSING): its reply was lost, or the
 * customer closed the tab before the booking was confirmed. The gateway is
 * asked whether money came in:
 *   - it did: settled like any payment, so the booking is confirmed, or the
 *     money refunded if the booking can't take it any more.
 *   - it didn't, and the hold can still be paid: left open.
 *   - it didn't, the hold is gone, and the payment is older than
 *     config.payments.abandonAfterMs: closed as FAILED (abandoned).
 * A payment already closed as abandoned is checked too (money can still be
 * paid into a Checkout window left open): settled if money came in.
 * Returns 'confirmed', 'refunded', 'open', 'abandoned', or 'closed' if it was no
 * longer open. Throws if the gateway can't be asked: try again later.
 */
async function reconcilePayment(paymentId, { now = new Date() } = {}) {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  const abandoned = payment?.status === 'FAILED' && payment.failureCode === ABANDONED;
  if (!payment || (payment.status !== 'PROCESSING' && !abandoned)) return 'closed';

  const chargeId = await moneyIn(payment);
  if (chargeId) {
    try {
      await settle(payment, chargeId);
    } catch (err) {
      // refundedInstead: the money is going back. That is the answer, not a failure.
      if (!(err instanceof AppError)) throw err;
    }
    const after = await prisma.payment.findUnique({ where: { id: paymentId }, select: { status: true } });
    return after.status === 'SUCCEEDED' ? 'confirmed' : 'refunded';
  }
  if (abandoned) return 'closed';

  const booking = await prisma.booking.findUnique({ where: { id: payment.bookingId }, select: { status: true, expiresAt: true } });
  const payable = booking.status === 'PENDING' && booking.expiresAt > now;
  const old = now - payment.createdAt >= config.payments.abandonAfterMs;
  if (payable || !old) {
    // Checked: look again after a while (the loop picks the least recently checked first).
    await prisma.payment.updateMany({ where: { id: paymentId, status: 'PROCESSING' }, data: { updatedAt: now } });
    return 'open';
  }
  // Only if still open: money settled by a request at this moment wins.
  const { count } = await prisma.payment.updateMany({
    where: { id: paymentId, status: 'PROCESSING' },
    data: { status: 'FAILED', failureCode: ABANDONED, failureMessage: 'The hold ended before this payment was completed. Nothing was charged.' },
  });
  return count ? 'abandoned' : 'closed';
}

module.exports = { startPayment, confirmPayment, chargeSimulated, reconcilePayment };
