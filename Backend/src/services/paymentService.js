/**
 * Paying for a hold (phase 5), with Razorpay Standard Web Checkout.
 *
 *   startPayment   - creates (or reuses) the Razorpay order for a PENDING booking
 *                    and returns what the browser needs to open Checkout.
 *   confirmPayment - takes what Checkout returned, checks it with Razorpay, and
 *                    confirms the booking: seats become BOOKED.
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
const { REFUND_REASONS, tryRefund } = require('../payments/refunds');
const { broadcastSeats } = require('../realtime/socket');
const { getBooking } = require('./bookingService');

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

const requestHash = (bookingId) => crypto.createHash('sha256').update(`start-payment|${bookingId}`).digest('hex');

function requireRazorpay() {
  if (config.payments.gateway !== 'razorpay') {
    throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payment is not set up on this server');
  }
}

const providerDown = (err) =>
  new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider could not be reached. Try again in a moment.', {
    retryable: err.kind === 'unavailable',
  });

const paymentView = (p) => ({ id: p.id, status: p.status, amountMinor: p.amountMinor, currency: p.currency, orderId: p.orderId });

/** What the browser passes to Razorpay Checkout. */
function checkoutFor(payment, booking) {
  return {
    payment: paymentView(payment),
    checkout: {
      key: razorpay.keyId(),
      orderId: payment.orderId,
      amount: payment.amountMinor,
      currency: payment.currency,
      name: 'TicketX',
      description: `${booking.show.title}: ${booking.seats.map((s) => s.label).join(', ')}`,
    },
  };
}

/** The answer to a request repeated with the same Idempotency-Key. */
async function replay(payment, hash) {
  if (payment.requestHash !== hash) {
    throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different payment');
  }
  if (payment.status === 'FAILED') {
    throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', payment.failureMessage ?? 'The payment could not be started', { retryable: true });
  }
  if (!payment.orderId) throw conflict('PAYMENT_IN_PROGRESS', 'This payment is still being set up. Try again in a moment.');
  return checkoutFor(payment, await getBooking({ bookingId: payment.bookingId, userId: payment.userId }));
}

async function startPayment({ bookingId, userId, idempotencyKey }) {
  requireRazorpay();
  const hash = requestHash(bookingId);

  const byKey = await prisma.payment.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
  if (byKey) return replay(byKey, hash);

  const booking = await getBooking({ bookingId, userId }); // 404 if it isn't this user's
  if (booking.status === 'CONFIRMED') throw conflict('ALREADY_PAID', 'This booking is already paid for');
  if (booking.status !== 'PENDING') throw conflict('BOOKING_NOT_PAYABLE', 'This booking was released. Hold the seats again to pay.');
  if (booking.holdExpired) throw conflict('HOLD_EXPIRED', 'This hold has run out. Release it and hold the seats again.');

  // A second tab or a new click: keep paying the order that's already open.
  const open = await prisma.payment.findFirst({
    where: { bookingId, provider: 'razorpay', status: 'PROCESSING', orderId: { not: null } },
    orderBy: { createdAt: 'desc' },
  });
  if (open) return checkoutFor(open, booking);

  let payment;
  try {
    payment = await prisma.payment.create({
      data: {
        bookingId,
        userId,
        provider: 'razorpay',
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
  requireRazorpay();
  const payment = await prisma.payment.findUnique({ where: { orderId } });
  if (!payment || payment.userId !== userId || payment.bookingId !== bookingId) throw notFound('Payment');

  if (payment.status !== 'PROCESSING') return answerRepeat(payment, paymentId);

  if (!razorpay.isValidSignature({ orderId, paymentId, signature })) {
    throw new AppError(400, 'INVALID_SIGNATURE', 'The payment confirmation is not valid');
  }

  let rp;
  try {
    rp = await razorpay.fetchPayment(paymentId);
    if (rp.status === 'authorized') {
      rp = await razorpay.capturePayment(paymentId, payment.amountMinor, payment.currency).catch((err) => {
        // Refused: maybe a confirmation running at the same moment captured it first.
        if (err instanceof razorpay.RazorpayError && err.kind === 'rejected') return razorpay.fetchPayment(paymentId);
        throw err;
      });
    }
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
    `This booking was released before the payment completed, so the payment ${refunding ? 'is being' : 'was'} refunded.`,
    details,
  );
}

/**
 * The answer to a confirmation for a payment that is no longer PROCESSING:
 * the same confirmation sent again (a retry, a second tab) gets the same answer.
 */
async function answerRepeat(payment, paymentId) {
  if (payment.chargeId !== paymentId) throw conflict('PAYMENT_CLOSED', 'This payment is already closed');
  const paidThenCancelled = payment.refundReason === REFUND_REASONS.CUSTOMER_CANCELLED;
  if (payment.status === 'SUCCEEDED' || paidThenCancelled) {
    return { booking: await getBooking({ bookingId: payment.bookingId, userId: payment.userId }) };
  }
  throw refundedInstead(payment);
}

/** Money is in. Confirm the booking, or refund it if the booking can no longer be confirmed. */
async function settle(payment, razorpayPaymentId) {
  const outcome = await prisma.$transaction(async (tx) => {
    // Lock order everywhere: the booking, then its payment.
    const [row] = await tx.$queryRaw`
      SELECT status::text AS status, show_id AS "showId"
      FROM bookings WHERE id = ${payment.bookingId}::uuid
      FOR UPDATE`;
    // The same payment confirmed twice at once (a retried request, two tabs):
    // only the first gets past here, the other answers like a repeat.
    const [current] = await tx.$queryRaw`SELECT status::text AS status FROM payments WHERE id = ${payment.id}::uuid FOR UPDATE`;
    if (current.status !== 'PROCESSING') return { repeat: true };

    if (row.status !== 'PENDING') {
      // Released, or paid by another payment, while the customer was paying:
      // record that the money is owed back before asking Razorpay for it.
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: 'REFUNDING',
          chargeId: razorpayPaymentId,
          refundReason: row.status === 'CONFIRMED' ? REFUND_REASONS.DUPLICATE_PAYMENT : REFUND_REASONS.BOOKING_RELEASED,
        },
      });
      return { confirmed: false };
    }

    const seats = await tx.bookingSeat.findMany({ where: { bookingId: payment.bookingId, active: true }, select: { seatId: true } });
    const seatIds = seats.map((s) => s.seatId).sort((a, b) => a - b);
    await tx.seat.updateMany({ where: { id: { in: seatIds } }, data: { status: 'BOOKED' } });
    await tx.booking.update({ where: { id: payment.bookingId }, data: { status: 'CONFIRMED' } });
    await tx.payment.update({ where: { id: payment.id }, data: { status: 'SUCCEEDED', chargeId: razorpayPaymentId } });
    return { confirmed: true, showId: row.showId, seatIds };
  }, TX_OPTIONS);

  if (outcome.repeat) return answerRepeat(await prisma.payment.findUnique({ where: { id: payment.id } }), razorpayPaymentId);
  if (outcome.confirmed) {
    broadcastSeats(outcome.showId, outcome.seatIds, 'BOOKED');
    return { booking: await getBooking({ bookingId: payment.bookingId, userId: payment.userId }) };
  }

  // tryRefund never throws: if Razorpay can't be reached, the payment stays
  // REFUNDING and the retry loop finishes the refund.
  const now = (await tryRefund(payment.id)) ?? (await prisma.payment.findUnique({ where: { id: payment.id } }));
  throw refundedInstead(now);
}

module.exports = { startPayment, confirmPayment };
