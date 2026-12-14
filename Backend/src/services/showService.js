const { prisma } = require('../db/prisma');
const config = require('../config');
const { notFound } = require('../utils/errors');

/** Upcoming shows with how many seats are still available. */
async function listShows() {
  const shows = await prisma.show.findMany({
    where: { startsAt: { gt: new Date() } },
    orderBy: { startsAt: 'asc' },
    include: { _count: { select: { seats: { where: { status: 'AVAILABLE' } } } } },
  });
  return shows.map(({ _count, ...show }) => ({
    ...show,
    currency: config.currency,
    availableSeats: _count.seats,
  }));
}

/** One show and its full seat grid. */
async function getSeatMap(showId) {
  const show = await prisma.show.findUnique({
    where: { id: showId },
    select: { id: true, title: true, venue: true, startsAt: true, priceMinor: true },
  });
  if (!show) throw notFound('Show');

  const seats = await prisma.seat.findMany({
    where: { showId },
    orderBy: [{ rowLabel: 'asc' }, { seatNumber: 'asc' }],
    select: { id: true, rowLabel: true, seatNumber: true, status: true },
  });

  return {
    show: { ...show, currency: config.currency },
    seats: seats.map((s) => ({
      id: s.id,
      label: `${s.rowLabel}${s.seatNumber}`,
      row: s.rowLabel,
      number: s.seatNumber,
      status: s.status,
    })),
  };
}

module.exports = { listShows, getSeatMap };
