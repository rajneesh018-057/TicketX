/**
 * Booking lifecycle
 *
 *   holdSeats      ->  PENDING   (Redis locks + booking_seats rows, expires after HOLD_TTL_MS)
 *   payBooking     ->  CONFIRMED (charge, then confirm; refund if confirm is no longer possible)
 *   cancelBooking  ->  CANCELLED (if PENDING) or REFUNDED (if CONFIRMED)
 *   expiry worker  ->  EXPIRED   (PENDING past expires_at)
 *
 * Concurrency defences, from fastest to strongest:
 *   1. Redis Lua lock   - atomic all-or-nothing seat lock, rejects most contention in ~1ms
 *   2. Partial unique index booking_seats(seat_id) WHERE active
 *                       - a seat can never be in two active bookings, even if Redis fails
 *   3. SELECT ... FOR UPDATE on the booking row
 *                       - serialises pay / cancel / expire for the same booking
 *   4. Partial unique index payments(booking_id) WHERE status = 'SUCCEEDED'
 *                       - a booking can never be charged successfully twice
 */
const { randomUUID } = require('crypto');
const { prisma, isUniqueViolation } = require('../db/prisma');
const seatLock = require('../redis/seatLock');
const gateway = require('./paymentGateway');
const { emitSeatsChanged } = require('../realtime');
const config = require('../config');
const { AppError, notFound, conflict } = require('../utils/errors');

const TX_OPTIONS = { timeout: 10_000, maxWait: 5_000 };

const bookingInclude = {
  show: { select: { id: true, title: true, venue: true, startsAt: true } },
  seats: { include: { seat: { select: { id: true, rowLabel: true, seatNumber: true } } } },
  payments: { orderBy: { createdAt: 'asc' } },
};

function toBookingView(b) {
  return {
    id: b.id,
    status: b.status,
    userId: b.userId,
    amountMinor: b.amountMinor,
    currency: config.currency,
    expiresAt: b.expiresAt,
    createdAt: b.createdAt,
    show: b.show,
    seats: b.seats.map((bs) => ({
      id: bs.seat.id,
      label: `${bs.seat.rowLabel}${bs.seat.seatNumber}`,
    })),
    payments: b.payments.map((p) => ({
      id: p.id,
      status: p.status,
      amountMinor: p.amountMinor,
      providerRef: p.providerRef,
      refundRef: p.refundRef,
      failureReason: p.failureReason,
      createdAt: p.createdAt,
      refundedAt: p.refundedAt,
    })),
  };
}

async function getBooking(bookingId, userId) {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, userId },
    include: bookingInclude,
  });
  if (!booking) throw notFound('Booking');
  return toBookingView(booking);
}

async function listBookings(userId) {
  const bookings = await prisma.booking.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 50,
    include: bookingInclude,
  });
  return bookings.map(toBookingView);
}

// ---------------------------------------------------------------------------
// Hold
// ---------------------------------------------------------------------------

async function holdSeats({ showId, userId, seatIds }) {
  const show = await prisma.show.findUnique({
    where: { id: showId },
    select: { startsAt: true, priceMinor: true },
  });
  if (!show) throw notFound('Show');
  if (show.startsAt <= new Date()) throw conflict('SHOW_STARTED', 'This show has already started');

  const seats = await prisma.seat.findMany({
    where: { showId, id: { in: seatIds } },
    select: { id: true, status: true },
  });
  if (seats.length !== seatIds.length) throw notFound('One or more seats');

  const booked = seats.filter((s) => s.status === 'BOOKED').map((s) => s.id);
  if (booked.length) {
    throw conflict('SEAT_UNAVAILABLE', 'One or more seats are already booked', { seatIds: booked });
  }

  // 1. Fast path: atomic Redis lock on all seats. The booking id is the lock owner.
  const bookingId = randomUUID();
  const conflictingSeat = await seatLock.acquire(showId, seatIds, bookingId, config.holdTtlMs);
  if (conflictingSeat !== null) {
    throw conflict('SEAT_UNAVAILABLE', 'Someone else is holding one of these seats', {
      seatIds: [conflictingSeat],
    });
  }

  // 2. Durable record. The partial unique index rejects the insert if any seat
  //    is already in an active booking (e.g. Redis restarted and lost the locks).
  try {
    await prisma.booking.create({
      data: {
        id: bookingId,
        showId,
        userId,
        status: 'PENDING',
        amountMinor: show.priceMinor * seatIds.length,
        expiresAt: new Date(Date.now() + config.holdTtlMs),
        seats: { createMany: { data: seatIds.map((seatId) => ({ seatId })) } },
      },
    });
  } catch (err) {
    await seatLock.release(showId, seatIds, bookingId);
    if (isUniqueViolation(err)) {
      throw conflict('SEAT_UNAVAILABLE', 'One or more seats were just taken', { seatIds });
    }
    throw err;
  }

  emitSeatsChanged(showId, seatIds, 'HELD');
  return getBooking(bookingId, userId);
}

// ---------------------------------------------------------------------------
// Pay
// ---------------------------------------------------------------------------

/**
 * Charge-then-confirm as a two-step saga:
 *   step 1  charge the card at the (external) gateway
 *   step 2  confirm the booking in our DB under a row lock
 *   compensation: if step 2 cannot happen (hold expired, booking cancelled,
 *                 already paid by a parallel request), refund the charge.
 *
 * We do not hold a DB transaction open across the network call to the gateway.
 */
async function payBooking({ bookingId, userId, idempotencyKey, simulate }) {
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, userId } });
  if (!booking) throw notFound('Booking');
  if (booking.status === 'CONFIRMED') throw conflict('ALREADY_PAID', 'This booking is already paid');
  if (booking.status !== 'PENDING') {
    throw conflict('BOOKING_NOT_PAYABLE', `Booking is ${booking.status.toLowerCase()}`);
  }
  if (booking.expiresAt <= new Date()) {
    throw new AppError(410, 'HOLD_EXPIRED', 'Your seat hold has expired. Please select seats again.');
  }

  // Step 1: charge. The key is scoped to the booking so the gateway never
  // charges the same request twice.
  const charge = await gateway.charge({
    amountMinor: booking.amountMinor,
    idempotencyKey: `${bookingId}:${idempotencyKey}`,
    simulate,
  });

  if (!charge.ok) {
    await prisma.payment.create({
      data: { bookingId, status: 'FAILED', amountMinor: booking.amountMinor, failureReason: charge.reason },
    });
    throw new AppError(402, 'PAYMENT_FAILED', 'Payment was declined. You can retry with a new Idempotency-Key.', {
      reason: charge.reason,
    });
  }

  // Step 2: confirm under a row lock.
  let seatIds;
  try {
    seatIds = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw`
        SELECT status::text AS status, (expires_at > now()) AS live
        FROM bookings WHERE id = ${bookingId}::uuid
        FOR UPDATE`;

      if (locked.status === 'CONFIRMED') throw conflict('ALREADY_PAID', 'This booking is already paid');
      if (locked.status !== 'PENDING') {
        throw conflict('BOOKING_NOT_PAYABLE', `Booking is ${locked.status.toLowerCase()}`);
      }
      if (!locked.live) throw new AppError(410, 'HOLD_EXPIRED', 'Your seat hold expired during payment');

      await tx.payment.create({
        data: { bookingId, status: 'SUCCEEDED', amountMinor: booking.amountMinor, providerRef: charge.ref },
      });
      await tx.booking.update({ where: { id: bookingId }, data: { status: 'CONFIRMED' } });

      const active = await tx.bookingSeat.findMany({
        where: { bookingId, active: true },
        select: { seatId: true },
      });
      const ids = active.map((s) => s.seatId);
      await tx.seat.updateMany({ where: { id: { in: ids } }, data: { status: 'BOOKED' } });
      return ids;
    }, TX_OPTIONS);
  } catch (err) {
    // Compensation: undo step 1.
    // In production this refund would go through a durable retry queue (outbox)
    // so that a crash here can never leave a customer charged without a ticket.
    const refund = await gateway.refund({ ref: charge.ref });
    await prisma.payment
      .create({
        data: {
          bookingId,
          status: 'REFUNDED',
          amountMinor: booking.amountMinor,
          providerRef: charge.ref,
          refundRef: refund.ref,
          refundedAt: new Date(),
          failureReason: `COMPENSATED:${err.code ?? 'ERROR'}`,
        },
      })
      .catch((e) => console.error('[pay] failed to record compensation', e));

    if (isUniqueViolation(err)) throw conflict('ALREADY_PAID', 'This booking was already paid. Your charge was refunded.');
    if (err instanceof AppError) {
      throw new AppError(err.status, err.code, `${err.message}. Your charge has been refunded.`, err.details);
    }
    throw err;
  }

  // Seats are permanently BOOKED in the DB now, so the temporary locks can go.
  await seatLock.release(booking.showId, seatIds, bookingId);
  emitSeatsChanged(booking.showId, seatIds, 'BOOKED');
  return getBooking(bookingId, userId);
}

// ---------------------------------------------------------------------------
// Cancel / refund
// ---------------------------------------------------------------------------

async function cancelBooking({ bookingId, userId }) {
  const result = await prisma.$transaction(async (tx) => {
    const [b] = await tx.$queryRaw`
      SELECT b.status::text AS status, b.show_id AS "showId", b.user_id AS "userId",
             (s.starts_at > now()) AS upcoming
      FROM bookings b JOIN shows s ON s.id = b.show_id
      WHERE b.id = ${bookingId}::uuid
      FOR UPDATE OF b`;
    if (!b || b.userId !== userId) throw notFound('Booking');

    if (b.status !== 'PENDING' && b.status !== 'CONFIRMED') {
      throw conflict('BOOKING_NOT_CANCELLABLE', `Booking is already ${b.status.toLowerCase()}`);
    }
    if (b.status === 'CONFIRMED' && !b.upcoming) {
      throw conflict('SHOW_STARTED', 'Bookings cannot be refunded after the show has started');
    }

    const active = await tx.bookingSeat.findMany({ where: { bookingId, active: true }, select: { seatId: true } });
    const seatIds = active.map((s) => s.seatId);

    if (b.status === 'CONFIRMED') {
      const payment = await tx.payment.findFirst({ where: { bookingId, status: 'SUCCEEDED' } });
      // Refunding inside the transaction keeps the booking locked until the
      // provider confirms. If the refund call throws, nothing is committed.
      const refund = await gateway.refund({ ref: payment.providerRef });
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: 'REFUNDED', refundRef: refund.ref, refundedAt: new Date() },
      });
      await tx.seat.updateMany({ where: { id: { in: seatIds } }, data: { status: 'AVAILABLE' } });
    }

    await tx.bookingSeat.updateMany({ where: { bookingId, active: true }, data: { active: false } });
    await tx.booking.update({
      where: { id: bookingId },
      data: { status: b.status === 'CONFIRMED' ? 'REFUNDED' : 'CANCELLED' },
    });
    return { showId: b.showId, seatIds };
  }, TX_OPTIONS);

  await seatLock.release(result.showId, result.seatIds, bookingId);
  emitSeatsChanged(result.showId, result.seatIds, 'AVAILABLE');
  return getBooking(bookingId, userId);
}

module.exports = { holdSeats, payBooking, cancelBooking, getBooking, listBookings };
