const { prisma } = require('../db/prisma');
const config = require('../config');
const { notFound } = require('../utils/errors');

// A seat is free when it is not paid for and not part of any active booking.
const freeSeatWhere = { status: 'AVAILABLE', bookingSeats: { none: { active: true } } };

/** Upcoming shows, not cancelled, with how many seats are still free to hold. */
async function listShows() {
  const shows = await prisma.show.findMany({
    where: { startsAt: { gt: new Date() }, cancelledAt: null },
    orderBy: { startsAt: 'asc' },
    include: { _count: { select: { seats: { where: freeSeatWhere } } } },
  });
  return shows.map(({ _count, ...show }) => ({
    ...show,
    currency: config.currency,
    availableSeats: _count.seats,
  }));
}

/**
 * One show and its full seat grid. Each seat is
 *   BOOKED    - paid for
 *   HELD      - in someone's active (pending) booking
 *   AVAILABLE - free to hold
 */
async function getSeatMap(showId) {
  const [show, seats] = await Promise.all([
    prisma.show.findUnique({
      where: { id: showId },
      select: { id: true, title: true, venue: true, startsAt: true, priceMinor: true, imageUrl: true, posterUrl: true, description: true, cancelledAt: true, cancelReason: true },
    }),
    prisma.seat.findMany({
      where: { showId },
      orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }],
      select: {
        id: true,
        rowLabel: true,
        seatNumber: true,
        status: true,
        // At most one row can be active per seat (enforced by a unique index).
        bookingSeats: { where: { active: true }, select: { bookingId: true }, take: 1 },
      },
    }),
  ]);
  if (!show) throw notFound('Show');

  const seatViews = seats.map((s) => ({
    id: s.id,
    label: `${s.rowLabel}${s.seatNumber}`,
    row: s.rowLabel,
    number: s.seatNumber,
    status: s.status === 'BOOKED' ? 'BOOKED' : s.bookingSeats.length > 0 ? 'HELD' : 'AVAILABLE',
  }));

  const summary = { AVAILABLE: 0, HELD: 0, BOOKED: 0 };
  for (const s of seatViews) summary[s.status]++;

  return {
    show: { ...show, currency: config.currency },
    summary: { available: summary.AVAILABLE, held: summary.HELD, booked: summary.BOOKED, total: seatViews.length },
    seats: seatViews,
  };
}

module.exports = { listShows, getSeatMap };
