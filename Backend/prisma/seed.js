/**
 * Seeds demo shows with a seat grid.
 *   npm run db:seed     -> seeds only if there are no shows yet
 *   npm run db:reset    -> deletes all payments, bookings, shows and seats first, then seeds (users are kept)
 */
const { prisma } = require('../src/db/prisma');
const { redis, connectRedis, closeRedis, isRedisReady } = require('../src/redis/client');

const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const SEATS_PER_ROW = 12;
const DAY = 24 * 60 * 60 * 1000;

const DEMO_SHOWS = [
  { title: 'Interstellar (Re-release)', venue: 'PVR Screen 1', inDays: 2, priceMinor: 25000 },
  { title: 'Live Music Night', venue: 'Arena Hall', inDays: 7, priceMinor: 150000 },
];

/** Seat ids start again at 1, so old Redis seat locks would block the new seats. */
async function clearSeatLocks() {
  await connectRedis();
  if (!isRedisReady()) return console.log('[seed] Redis is down: old seat locks, if any, expire within 5 minutes');
  let removed = 0;
  for await (const keys of redis.scanStream({ match: 'seatlock:*', count: 500 })) {
    if (keys.length) removed += await redis.del(...keys);
  }
  console.log(`[seed] removed ${removed} Redis seat locks`);
}

async function seed({ reset }) {
  if (reset) {
    // RESTART IDENTITY makes the demo shows 1 and 2 again after every reset.
    // The simulated gateway's ledger goes too: its charges belong to the deleted payments.
    await prisma.$executeRaw`TRUNCATE payments, sim_gateway_charges, booking_seats, bookings, seats, shows RESTART IDENTITY`;
    await clearSeatLocks();
    console.log('[seed] wiped existing payments, bookings, shows and seats (users are kept)');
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
  .finally(() => Promise.allSettled([prisma.$disconnect(), closeRedis()]));
