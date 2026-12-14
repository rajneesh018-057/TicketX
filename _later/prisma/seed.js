/**
 * Seeds demo shows with a seat grid.
 *   npm run db:seed     -> seeds only if there are no shows yet
 *   npm run db:reset    -> deletes all booking data and shows first, and flushes Redis seat locks
 */
const { prisma } = require('../src/db/prisma');
const { closeRedis } = require('../src/redis/client');
const seatLock = require('../src/redis/seatLock');

const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const SEATS_PER_ROW = 12;
const DAY = 24 * 60 * 60 * 1000;

const DEMO_SHOWS = [
  { title: 'Interstellar (Re-release)', venue: 'PVR Screen 1', inDays: 2, priceMinor: 25000 },
  { title: 'Live Music Night', venue: 'Arena Hall', inDays: 7, priceMinor: 150000 },
];

async function seed({ reset }) {
  if (reset) {
    await prisma.$transaction([
      prisma.idempotencyKey.deleteMany(),
      prisma.payment.deleteMany(),
      prisma.bookingSeat.deleteMany(),
      prisma.booking.deleteMany(),
      prisma.seat.deleteMany(),
      prisma.show.deleteMany(),
    ]);
    await seatLock.flushAll();
    console.log('[seed] wiped existing data');
  }

  const existing = await prisma.show.count();
  if (existing > 0) {
    console.log(`[seed] ${existing} show(s) already present, skipping`);
    return;
  }

  for (const s of DEMO_SHOWS) {
    const show = await prisma.show.create({
      data: {
        title: s.title,
        venue: s.venue,
        startsAt: new Date(Date.now() + s.inDays * DAY),
        priceMinor: s.priceMinor,
        seats: {
          createMany: {
            data: ROWS.flatMap((rowLabel) =>
              Array.from({ length: SEATS_PER_ROW }, (_, i) => ({ rowLabel, seatNumber: i + 1 }))
            ),
          },
        },
      },
    });
    console.log(`[seed] show #${show.id} "${show.title}" with ${ROWS.length * SEATS_PER_ROW} seats`);
  }
}

seed({ reset: process.argv.includes('--reset') })
  .catch((err) => {
    console.error('[seed] failed', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await closeRedis();
  });
