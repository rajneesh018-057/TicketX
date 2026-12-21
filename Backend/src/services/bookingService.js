/**
 * Bookings
 *
 * Phase 2 (database only): holding seats creates a PENDING booking. Double
 * booking is prevented by the database itself: the partial unique index
 * booking_seats_one_active_per_seat allows a seat in only one active booking,
 * so when two users race for a seat exactly one INSERT succeeds.
 *
 * Phase 3: a Redis lock per seat sits in front of that (see redis/seatLocks.js).
 * Requests for a seat someone just locked are turned away before the slower
 * database work. Redis is only a filter: the database still has the final say.
 */
const { prisma, isUniqueViolation } = require('../db/prisma');
const config = require('../config');
const { AppError, notFound, conflict } = require('../utils/errors');
const { lockSeats, unlockSeats } = require('../redis/seatLocks');

const seatLabel = (seat) => `${seat.rowLabel}${seat.seatNumber}`;

// Interactive transactions: allow time for a free connection and for several
// round trips to a remote database (Prisma's defaults are 2 s and 5 s).
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

const bookingInclude = {
  show: { select: { id: true, title: true, venue: true, startsAt: true } },
  seats: {
    include: { seat: { select: { id: true, rowLabel: true, seatNumber: true } } },
    orderBy: { seatId: 'asc' },
  },
};

function toBookingView(b) {
  return {
    id: b.id,
    status: b.status,
    // A PENDING hold past its expiry time. Its seats stay blocked until it is
    // cancelled (or, from phase 6, released automatically).
    holdExpired: b.status === 'PENDING' && b.expiresAt <= new Date(),
    amountMinor: b.amountMinor,
    currency: config.currency,
    expiresAt: b.expiresAt,
    createdAt: b.createdAt,
    show: b.show,
    seats: b.seats.map((bs) => ({ id: bs.seat.id, label: seatLabel(bs.seat) })),
  };
}

/** Labels of the given seats that are currently in someone's active booking. */
async function takenSeatLabels(seatIds) {
  const rows = await prisma.bookingSeat.findMany({
    where: { seatId: { in: seatIds }, active: true },
    select: { seat: { select: { rowLabel: true, seatNumber: true } } },
  });
  return rows.map((r) => seatLabel(r.seat));
}

const seatsTaken = (labels) =>
  conflict('SEAT_UNAVAILABLE', 'Some seats were just taken by someone else', { seats: labels });

/**
 * Hold seats for a user: creates a PENDING booking that expires after
 * config.booking.holdTtlMs. All seats are held or none are.
 */
async function holdSeats({ showId, userId, seatIds }) {
  // 1. Redis first: during a rush, almost everyone stops here.
  const lock = await lockSeats({ showId, seatIds, userId, ttlMs: config.booking.holdTtlMs });
  if (lock.takenSeatIds.length) {
    // One small query, only to name the seats in the message.
    const taken = await prisma.seat.findMany({
      where: { showId, id: { in: lock.takenSeatIds } },
      select: { rowLabel: true, seatNumber: true },
      orderBy: { id: 'asc' },
    });
    throw seatsTaken(taken.map(seatLabel));
  }

  // 2. The database decides. If it says no, release the Redis lock again.
  try {
    return await createHold({ showId, userId, seatIds });
  } catch (err) {
    await unlockSeats({ showId, seatIds, owner: lock.token });
    throw err;
  }
}

async function createHold({ showId, userId, seatIds }) {
  // Independent reads, run in parallel: each is a network round trip to the database.
  const [show, seats, existingHold] = await Promise.all([
    prisma.show.findUnique({
      where: { id: showId },
      select: { startsAt: true, priceMinor: true },
    }),
    prisma.seat.findMany({
      where: { showId, id: { in: seatIds } },
      select: { id: true, rowLabel: true, seatNumber: true, status: true },
    }),
    prisma.booking.findFirst({
      where: { userId, showId, status: 'PENDING', expiresAt: { gt: new Date() } },
      select: { id: true },
    }),
  ]);

  if (!show) throw notFound('Show');
  if (show.startsAt <= new Date()) throw conflict('SHOW_STARTED', 'This show has already started');

  if (seats.length !== seatIds.length) {
    const found = new Set(seats.map((s) => s.id));
    throw new AppError(404, 'SEAT_NOT_FOUND', 'Some seats do not exist in this show', {
      seatIds: seatIds.filter((id) => !found.has(id)),
    });
  }

  const booked = seats.filter((s) => s.status === 'BOOKED');
  if (booked.length) {
    throw conflict('SEAT_UNAVAILABLE', 'Some seats are already booked', { seats: booked.map(seatLabel) });
  }

  // One active hold per user per show, so a single account cannot hold the
  // whole venue by sending many requests.
  if (existingHold) {
    throw conflict('HOLD_EXISTS', 'You already have seats on hold for this show. Pay for or cancel that booking first.', {
      bookingId: existingHold.id,
    });
  }

  try {
    const booking = await prisma.booking.create({
      data: {
        showId,
        userId,
        status: 'PENDING',
        amountMinor: show.priceMinor * seatIds.length,
        expiresAt: new Date(Date.now() + config.booking.holdTtlMs),
        seats: { createMany: { data: seatIds.map((seatId) => ({ seatId })) } },
      },
      include: bookingInclude,
    });
    return toBookingView(booking);
  } catch (err) {
    // Another user's booking got one of these seats first.
    if (isUniqueViolation(err)) {
      throw seatsTaken(await takenSeatLabels(seatIds));
    }
    throw err;
  }
}

const BOOKING_STATUSES = ['PENDING', 'CONFIRMED', 'CANCELLED'];

/** The user's bookings, newest first (latest 50). */
async function listBookings({ userId, status }) {
  const bookings = await prisma.booking.findMany({
    where: { userId, ...(status && { status }) },
    orderBy: { createdAt: 'desc' },
    take: 50,
    include: bookingInclude,
  });
  return bookings.map(toBookingView);
}

/** One booking. Someone else's booking is reported as not found. */
async function getBooking({ bookingId, userId }) {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, userId },
    include: bookingInclude,
  });
  if (!booking) throw notFound('Booking');
  return toBookingView(booking);
}

/**
 * Cancels a PENDING booking and frees its seats.
 *
 * The booking row is locked (SELECT ... FOR UPDATE) for the whole transaction,
 * so a cancel and a payment (phase 5) for the same booking can never both
 * succeed: whichever locks the row first wins, the other sees the new status.
 *
 * Cancelling an already cancelled booking returns it unchanged, so a client
 * can safely retry the request.
 */
async function cancelBooking({ bookingId, userId }) {
  const released = await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw`
      SELECT status::text AS status, user_id::text AS "userId"
      FROM bookings WHERE id = ${bookingId}::uuid
      FOR UPDATE`;
    if (!row || row.userId !== userId) throw notFound('Booking');

    if (row.status === 'CANCELLED') return false; // already done
    if (row.status === 'CONFIRMED') {
      throw conflict('BOOKING_NOT_CANCELLABLE', 'Paid bookings cannot be cancelled yet. Refunds come with payments.');
    }

    await tx.bookingSeat.updateMany({ where: { bookingId, active: true }, data: { active: false } });
    await tx.booking.update({ where: { id: bookingId }, data: { status: 'CANCELLED' } });
    return true;
  }, TX_OPTIONS);

  const booking = await getBooking({ bookingId, userId });
  if (released) {
    // Free the seats in Redis too, so the next person isn't turned away until the lock expires.
    await unlockSeats({ showId: booking.show.id, seatIds: booking.seats.map((s) => s.id), owner: userId });
  }
  return booking;
}

module.exports = { holdSeats, listBookings, getBooking, cancelBooking, BOOKING_STATUSES };
