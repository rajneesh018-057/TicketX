const { prisma } = require('../db/prisma');
const seatLock = require('../redis/seatLock');
const { notFound } = require('../utils/errors');

async function listShows() {
  const shows = await prisma.show.findMany({
    where: { startsAt: { gt: new Date() } },
    orderBy: { startsAt: 'asc' },
    include: { _count: { select: { seats: { where: { status: 'AVAILABLE' } } } } },
  });
  return shows.map(({ _count, ...show }) => ({ ...show, availableSeats: _count.seats }));
}

/**
 * Seat map for a show. A seat is
 *   BOOKED    - paid for (seats.status)
 *   HELD      - in an active pending booking, or locked in Redis right now
 *   AVAILABLE - otherwise
 */
async function getSeatMap(showId) {
  const show = await prisma.show.findUnique({
    where: { id: showId },
    select: { id: true, title: true, venue: true, startsAt: true, priceMinor: true },
  });
  if (!show) throw notFound('Show');

  const seats = await prisma.seat.findMany({
    where: { showId },
    orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }],
    select: {
      id: true,
      rowLabel: true,
      seatNumber: true,
      status: true,
      bookingSeats: { where: { active: true }, select: { bookingId: true }, take: 1 },
    },
  });

  const candidates = seats.filter((s) => s.status === 'AVAILABLE').map((s) => s.id);
  const locked = await seatLock.lockedSeatIds(showId, candidates);

  return {
    show,
    seats: seats.map((s) => ({
      id: s.id,
      label: `${s.rowLabel}${s.seatNumber}`,
      row: s.rowLabel,
      number: s.seatNumber,
      status:
        s.status === 'BOOKED'
          ? 'BOOKED'
          : s.bookingSeats.length > 0 || locked.has(s.id)
            ? 'HELD'
            : 'AVAILABLE',
    })),
  };
}

module.exports = { listShows, getSeatMap };
