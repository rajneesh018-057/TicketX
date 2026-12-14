/**
 * Bookings
 *
 * Phase 2 (database only): holding seats creates a PENDING booking. Double
 * booking is prevented by the database itself: the partial unique index
 * booking_seats_one_active_per_seat allows a seat in only one active booking,
 * so when two users race for a seat exactly one INSERT succeeds.
 */
const { prisma, isUniqueViolation } = require('../db/prisma');
const config = require('../config');
const { AppError, notFound, conflict } = require('../utils/errors');

const seatLabel = (seat) => `${seat.rowLabel}${seat.seatNumber}`;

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

/**
 * Hold seats for a user: creates a PENDING booking that expires after
 * config.booking.holdTtlMs. All seats are held or none are.
 */
async function holdSeats({ showId, userId, seatIds }) {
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
      throw conflict('SEAT_UNAVAILABLE', 'Some seats were just taken by someone else', {
        seats: await takenSeatLabels(seatIds),
      });
    }
    throw err;
  }
}

module.exports = { holdSeats, toBookingView, bookingInclude };
