/**
 * Race test: many users try to hold the SAME seat at the same instant.
 * Exactly one must win (201); everyone else must be rejected (409).
 *
 *   npm run race                                   100 users, show 1, first available seat
 *   npm run race -- --users 300 --seat E5          more users, a specific seat
 *   npm run race -- --url http://localhost:4000 --show 2
 *
 * The server must be running. Uses the same .env as the server: it creates
 * throwaway users directly in the database, signs their access tokens with
 * JWT_ACCESS_SECRET, and deletes the users and their bookings at the end.
 */
const jwt = require('jsonwebtoken');
const config = require('../src/config');
const { prisma } = require('../src/db/prisma');
const { connectRedis, closeRedis } = require('../src/redis/client');
const { unlockSeats } = require('../src/redis/seatLocks');

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const BASE = opt('url', `http://localhost:${config.port}`).replace(/\/$/, '');
const USERS = Number(opt('users', 100));
const SHOW = Number(opt('show', 1));
const SEAT = opt('seat', null);

if (!Number.isInteger(USERS) || USERS < 2 || USERS > 2000) {
  console.error('--users must be between 2 and 2000');
  process.exit(1);
}

// Throwaway users are recognisable by this email domain.
const RACE_DOMAIN = '@race.ticketx.local';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const tokenFor = (user) =>
  jwt.sign({ username: user.username }, config.auth.accessTokenSecret, {
    algorithm: 'HS256',
    subject: user.id,
    issuer: 'ticketx',
    expiresIn: '10m',
  });

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const ms = (n) => `${Math.round(n)} ms`;

async function removeRaceUsers() {
  const users = await prisma.user.findMany({ where: { email: { endsWith: RACE_DOMAIN } }, select: { id: true } });
  if (!users.length) return 0;
  const ids = users.map((u) => u.id);
  // The winner's seat is also locked in Redis: release it, or the next run finds it taken.
  const holds = await prisma.booking.findMany({
    where: { userId: { in: ids }, status: 'PENDING' },
    select: { userId: true, showId: true, seats: { select: { seatId: true } } },
  });
  for (const h of holds) {
    await unlockSeats({ showId: h.showId, seatIds: h.seats.map((s) => s.seatId), owner: h.userId });
  }
  await prisma.payment.deleteMany({ where: { userId: { in: ids } } });
  await prisma.booking.deleteMany({ where: { userId: { in: ids } } });
  const { count } = await prisma.user.deleteMany({ where: { id: { in: ids } } });
  return count;
}

async function holdSeat(token, seatId) {
  const t0 = performance.now();
  try {
    const res = await fetch(`${BASE}/api/shows/${SHOW}/holds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ seatIds: [seatId] }),
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, ms: performance.now() - t0, body };
  } catch (err) {
    return { status: 'NETWORK_ERROR', ms: performance.now() - t0, error: err.message };
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  // 0. Server up?
  const health = await fetch(`${BASE}/health`).then((r) => r.json()).catch(() => null);
  if (!health?.ok) throw new Error(`Server not reachable at ${BASE}. Start it with: npm run dev`);
  console.log(`Redis: ${health.redis === 'up' ? 'up, seat locks in use' : 'down, the database decides alone'}`);
  await connectRedis();

  const leftovers = await removeRaceUsers();
  if (leftovers) console.log(`(removed ${leftovers} users left over from an earlier run)`);

  // 1. Pick the seat.
  const map = await fetch(`${BASE}/api/shows/${SHOW}/seats`).then((r) => r.json());
  if (!map.seats) throw new Error(`Could not load show ${SHOW}: ${JSON.stringify(map)}`);
  const seat = SEAT ? map.seats.find((s) => s.label === SEAT.toUpperCase()) : map.seats.find((s) => s.status === 'AVAILABLE');
  if (!seat) throw new Error(SEAT ? `Seat ${SEAT} not found in show ${SHOW}` : `No available seat in show ${SHOW}`);
  if (seat.status !== 'AVAILABLE') {
    throw new Error(`Seat ${seat.label} is ${seat.status}. Pick another with --seat, or cancel the hold first.`);
  }

  // 2. Create the racers.
  const tag = Math.random().toString(36).slice(2, 6);
  process.stdout.write(`Creating ${USERS} test users... `);
  await prisma.user.createMany({
    data: Array.from({ length: USERS }, (_, i) => ({
      email: `race_${tag}_${i}${RACE_DOMAIN}`,
      username: `race_${tag}_${i}`,
      passwordHash: '!', // not a valid hash: these accounts can never log in
    })),
  });
  const users = await prisma.user.findMany({
    where: { email: { startsWith: `race_${tag}_`, endsWith: RACE_DOMAIN } },
    select: { id: true, username: true },
  });
  const tokens = users.map(tokenFor);
  console.log('done');

  try {
    // 3. Race: fire every request at once.
    console.log(`\nRacing ${USERS} users for seat ${seat.label} (show ${SHOW}) at ${BASE} ...`);
    const started = performance.now();
    const results = await Promise.all(tokens.map((t) => holdSeat(t, seat.id)));
    const elapsed = performance.now() - started;

    // 4. Report.
    const byStatus = {};
    for (const r of results) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    const winners = results.filter((r) => r.status === 201);
    const lat = results.map((r) => r.ms).sort((a, b) => a - b);

    console.log('\nResponses');
    for (const [status, count] of Object.entries(byStatus)) {
      const meaning = { 201: 'won the seat', 409: 'rejected (seat taken)' }[status] || 'unexpected';
      console.log(`  ${String(status).padEnd(14)} ${String(count).padStart(5)}   ${meaning}`);
    }
    console.log('\nLatency');
    console.log(`  p50 ${ms(percentile(lat, 50))}   p95 ${ms(percentile(lat, 95))}   p99 ${ms(percentile(lat, 99))}   max ${ms(lat.at(-1))}`);
    console.log(`  all ${USERS} requests finished in ${ms(elapsed)}  (${(USERS / (elapsed / 1000)).toFixed(1)} req/s)`);
    if (winners.length) console.log(`  winner's own request took ${ms(winners[0].ms)}`);

    const unexpected = results.filter((r) => r.status !== 201 && r.status !== 409);
    if (unexpected.length) {
      const sample = unexpected[0];
      console.log(`\n  sample unexpected response: ${sample.status} ${JSON.stringify(sample.body?.error ?? sample.error)}`);
    }

    // 5. Check the database agrees.
    const active = await prisma.bookingSeat.count({ where: { seatId: seat.id, active: true } });
    console.log('\nDatabase');
    console.log(`  active bookings holding ${seat.label}: ${active}`);

    const ok = winners.length === 1 && byStatus[409] === USERS - 1 && active === 1;
    console.log(ok ? '\nPASS: exactly one winner, no double booking.' : '\nFAIL: expected exactly 1 winner and 1 active booking.');
    process.exitCode = ok ? 0 : 1;
  } finally {
    // 6. Clean up: the winner's hold is deleted, so the seat is free again.
    const removed = await removeRaceUsers();
    console.log(`\nCleanup: removed ${removed} test users and their bookings.`);
  }
}

main()
  .catch((err) => {
    console.error(`\nError: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => Promise.allSettled([prisma.$disconnect(), closeRedis()]));
