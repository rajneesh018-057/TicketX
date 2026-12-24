/**
 * Payment race test: double payments, and paying and cancelling at the same moment.
 * Each scenario runs for several rounds, firing its requests all at once, then
 * checks that no money was lost or taken twice and no seat was sold twice.
 *
 *   npm run race:payments                          10 rounds of each scenario, show 1
 *   npm run race:payments -- --rounds 30 --clicks 8
 *   npm run race:payments -- --url http://localhost:4000 --show 2
 *   npm run race:payments -- --jitter 0             release at exactly the same moment as paying
 *
 * The server must be running with PAYMENT_GATEWAY=simulated (no real money).
 * Like `npm run race`, it uses the server's .env: it creates throwaway users
 * directly in the database and deletes them, their bookings and payments at the
 * end, putting their seats back on sale.
 *
 * Scenarios
 *   A  one payment, many clicks      the same payment charged N times at once
 *   B  two tabs                      two payments for one booking, charged at once
 *   C  pay and release               a hold paid and released at the same moment
 *   D  cancel and late retry         a paid booking cancelled N times while the payment is retried
 *   E  pay, release and grab         C, while another user tries to hold the same seat
 */
const crypto = require('crypto');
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
const ROUNDS = Number(opt('rounds', 10));
const CLICKS = Number(opt('clicks', 5));
const SHOW = Number(opt('show', 1));
// In C and E the release waits a random 0..JITTER ms, so it lands before, during
// and after the payment (a charge takes about GATEWAY_LATENCY_MS * 2 on the server).
const JITTER = Number(opt('jitter', 700));

if (!Number.isInteger(ROUNDS) || ROUNDS < 1 || ROUNDS > 200) {
  console.error('--rounds must be between 1 and 200');
  process.exit(1);
}
if (!Number.isInteger(JITTER) || JITTER < 0 || JITTER > 10000) {
  console.error('--jitter must be between 0 and 10000 (ms)');
  process.exit(1);
}
if (!Number.isInteger(CLICKS) || CLICKS < 2 || CLICKS > 50) {
  console.error('--clicks must be between 2 and 50');
  process.exit(1);
}

// Throwaway users are recognisable by this email domain.
const RACE_DOMAIN = '@payrace.ticketx.local';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const tokenFor = (user) =>
  jwt.sign({ username: user.username }, config.auth.accessTokenSecret, {
    algorithm: 'HS256',
    subject: user.id,
    issuer: 'ticketx',
    expiresIn: '30m',
  });

async function call(method, path, token, body, headers = {}) {
  try {
    const res = await fetch(BASE + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch (err) {
    return { status: 'NETWORK_ERROR', body: { error: { code: err.message } } };
  }
}
/** "200", or "409 ALREADY_PAID_REFUNDED": how a response is counted. */
const label = (r) => (r.body?.error ? `${r.status} ${r.body.error.code}` : String(r.status));

const hold = (token, seatId) => call('POST', `/api/shows/${SHOW}/holds`, token, { seatIds: [seatId] });
const start = (token, bookingId) =>
  call('POST', `/api/bookings/${bookingId}/payments`, token, undefined, { 'idempotency-key': crypto.randomUUID() });
const charge = (token, bookingId, paymentId) =>
  call('POST', `/api/bookings/${bookingId}/payments/${paymentId}/charge`, token, { token: 'tok_success' });
const cancel = (token, bookingId) => call('POST', `/api/bookings/${bookingId}/cancel`, token);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cancelSoon = async (token, bookingId) => {
  await sleep(Math.random() * JITTER);
  return cancel(token, bookingId);
};

async function freeSeat() {
  const map = await fetch(`${BASE}/api/shows/${SHOW}/seats`).then((r) => r.json());
  if (!map.seats) throw new Error(`Could not load show ${SHOW}: ${JSON.stringify(map)}`);
  const seat = map.seats.find((s) => s.status === 'AVAILABLE');
  if (!seat) throw new Error(`No available seat left in show ${SHOW}. Try --show or fewer --rounds.`);
  return seat;
}

/** Holds a free seat and starts paying for it. */
async function holdAndStart(user) {
  const seat = await freeSeat();
  const h = await hold(user.token, seat.id);
  if (h.status !== 201) throw new Error(`hold failed: ${label(h)}`);
  const s = await start(user.token, h.body.booking.id);
  if (s.status !== 201) throw new Error(`starting the payment failed: ${label(s)}`);
  if (s.body.checkout.provider !== 'simulated') {
    throw new Error('The server takes real payments. Restart it with PAYMENT_GATEWAY=simulated to run this test.');
  }
  return { seat, bookingId: h.body.booking.id, paymentId: s.body.checkout.paymentId };
}

/** What the database and the gateway hold for one booking now. */
async function stateOf(bookingId) {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { payments: true, seats: { include: { seat: true } } },
  });
  const charges = await prisma.simGatewayCharge.findMany({
    where: { idempotencyKey: { in: booking.payments.map((p) => p.id) } },
  });
  return { booking, charges, kept: charges.filter((c) => !c.refundId).length };
}

/**
 * The money rule for one booking: kept only if it's CONFIRMED, exactly once,
 * and every payment agrees with the gateway's ledger.
 */
function checkMoney({ booking, charges, kept }) {
  const problems = [];
  const want = booking.status === 'CONFIRMED' ? 1 : 0;
  if (kept !== want) problems.push(`${booking.status} booking keeps ${kept} charge(s), expected ${want}`);
  const succeeded = booking.payments.filter((p) => p.status === 'SUCCEEDED').length;
  if (succeeded !== want) problems.push(`${succeeded} SUCCEEDED payment(s), expected ${want}`);
  for (const c of charges) {
    const p = booking.payments.find((x) => x.id === c.idempotencyKey);
    if (p.chargeId !== c.id) problems.push(`gateway charge ${c.id} is not recorded on payment ${p.id} (${p.status})`);
    else if (c.refundId && !(p.status === 'REFUNDED' && p.refundId === c.refundId)) problems.push(`refund ${c.refundId} not recorded (${p.status})`);
    else if (!c.refundId && p.status !== 'SUCCEEDED') problems.push(`payment ${p.id} is ${p.status} but its charge was not refunded`);
  }
  if (booking.payments.some((p) => p.status === 'REFUNDING')) problems.push('a refund is still owed');
  return problems;
}

/** The seat rule: a CONFIRMED booking's seat is BOOKED and held; a CANCELLED one lets go of it. */
function checkSeats({ booking }) {
  const problems = [];
  for (const bs of booking.seats) {
    if (booking.status === 'CONFIRMED' && !(bs.active && bs.seat.status === 'BOOKED')) problems.push(`seat ${bs.seat.label} not BOOKED`);
    if (booking.status === 'CANCELLED' && bs.active) problems.push(`cancelled booking still holds ${bs.seat.label}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Scenarios: each round returns { outcome, problems }
// ---------------------------------------------------------------------------
const scenarios = [
  {
    id: 'A',
    name: `one payment, ${CLICKS} clicks at once`,
    users: 1,
    async round([u]) {
      const x = await holdAndStart(u);
      const res = await Promise.all(Array.from({ length: CLICKS }, () => charge(u.token, x.bookingId, x.paymentId)));
      const state = await stateOf(x.bookingId);
      const problems = [...checkMoney(state), ...checkSeats(state)];
      if (!res.every((r) => r.status === 200)) problems.push(`answers: ${res.map(label).join(', ')}`);
      if (state.charges.length !== 1) problems.push(`${state.charges.length} gateway charges, expected 1`);
      return { outcome: `${state.booking.status}, ${state.charges.length} charge`, problems };
    },
  },
  {
    id: 'B',
    name: 'two tabs: two payments for one booking, paid at once',
    users: 1,
    async round([u]) {
      const seat = await freeSeat();
      const h = await hold(u.token, seat.id);
      if (h.status !== 201) throw new Error(`hold failed: ${label(h)}`);
      const bookingId = h.body.booking.id;
      // Both tabs click Pay at the same moment. Usually they share one payment;
      // when they don't, the second tab's payment is made here, as if it had.
      const [s1, s2] = await Promise.all([start(u.token, bookingId), start(u.token, bookingId)]);
      const p1 = s1.body.checkout.paymentId;
      let p2 = s2.body.checkout.paymentId;
      if (p2 === p1) {
        p2 = (
          await prisma.payment.create({
            data: { bookingId, userId: u.id, provider: 'simulated', idempotencyKey: crypto.randomUUID(), requestHash: 'payrace-second-tab', amountMinor: h.body.booking.amountMinor, currency: h.body.booking.currency },
          })
        ).id;
      }
      const res = await Promise.all([charge(u.token, bookingId, p1), charge(u.token, bookingId, p2)]);
      const state = await stateOf(bookingId);
      const problems = [...checkMoney(state), ...checkSeats(state)];
      const answers = res.map(label).sort();
      if (answers.join() !== ['200', '409 ALREADY_PAID_REFUNDED'].join()) problems.push(`answers: ${answers.join(', ')}`);
      if (state.booking.status !== 'CONFIRMED') problems.push(`booking ${state.booking.status}`);
      if (!state.booking.payments.some((p) => p.refundReason === 'DUPLICATE_PAYMENT')) problems.push('no DUPLICATE_PAYMENT refund');
      return { outcome: `${state.booking.status}, second payment refunded`, problems };
    },
  },
  {
    id: 'C',
    name: 'pay and release a hold at the same moment',
    users: 1,
    async round([u]) {
      const x = await holdAndStart(u);
      const [paid, released] = await Promise.all([charge(u.token, x.bookingId, x.paymentId), cancelSoon(u.token, x.bookingId)]);
      const state = await stateOf(x.bookingId);
      const problems = [...checkMoney(state), ...checkSeats(state)];
      if (released.status !== 200) problems.push(`release answered ${label(released)}`);
      if (state.booking.status !== 'CANCELLED') problems.push(`booking ${state.booking.status}, expected CANCELLED`);
      const outcome = {
        '409 BOOKING_NOT_PAYABLE': 'released first, nothing charged',
        '409 BOOKING_RELEASED_REFUNDED': 'released first, charge refunded',
        200: 'paid first, then cancelled and refunded',
      }[label(paid)];
      if (!outcome) problems.push(`payment answered ${label(paid)}`);
      return { outcome: outcome ?? label(paid), problems };
    },
  },
  {
    id: 'D',
    name: `paid booking: ${CLICKS} cancels and ${CLICKS} late payment retries at once`,
    users: 1,
    async round([u]) {
      const x = await holdAndStart(u);
      const first = await charge(u.token, x.bookingId, x.paymentId);
      if (first.status !== 200) throw new Error(`paying failed: ${label(first)}`);
      const res = await Promise.all(
        Array.from({ length: CLICKS * 2 }, (_, i) => (i % 2 ? cancel(u.token, x.bookingId) : charge(u.token, x.bookingId, x.paymentId))),
      );
      const state = await stateOf(x.bookingId);
      const problems = [...checkMoney(state), ...checkSeats(state)];
      if (!res.every((r) => r.status === 200)) problems.push(`answers: ${[...new Set(res.map(label))].join(', ')}`);
      if (state.booking.status !== 'CANCELLED') problems.push(`booking ${state.booking.status}`);
      const refunds = state.charges.filter((c) => c.refundId).length;
      if (state.charges.length !== 1 || refunds !== 1) problems.push(`${state.charges.length} charge(s), ${refunds} refund(s); expected 1 and 1`);
      return { outcome: `${state.booking.status}, 1 charge, ${refunds} refund`, problems };
    },
  },
  {
    id: 'E',
    name: 'pay and release at once, while another user grabs the seat',
    users: 2,
    async round([u, other]) {
      const x = await holdAndStart(u);
      const [paid, , grab] = await Promise.all([
        charge(u.token, x.bookingId, x.paymentId),
        cancelSoon(u.token, x.bookingId),
        (async () => {
          // Keep trying for a moment, like an eager customer refreshing the seat map.
          for (let i = 0; i < 40; i++) {
            const g = await hold(other.token, x.seat.id);
            if (g.status !== 409) return g;
            await sleep(25);
          }
          return { status: 409 };
        })(),
      ]);
      const mine = await stateOf(x.bookingId);
      const problems = [...checkMoney(mine), ...checkSeats(mine)];
      const first = { '409 BOOKING_NOT_PAYABLE': 'released before charging', '409 BOOKING_RELEASED_REFUNDED': 'released while charging', 200: 'paid, then cancelled' }[label(paid)] ?? label(paid);
      let outcome = `${first}; seat not grabbed in time`;
      if (grab.status === 201) {
        const y = grab.body.booking.id;
        const s = await start(other.token, y);
        const paid = s.status === 201 ? await charge(other.token, y, s.body.checkout.paymentId) : s;
        const theirs = await stateOf(y);
        problems.push(...checkMoney(theirs), ...checkSeats(theirs));
        if (paid.status !== 200) problems.push(`the other user's payment answered ${label(paid)}`);
        outcome = `${first}; the other user got the seat and paid`;
      } else if (grab.status !== 409) problems.push(`the other user's hold answered ${label(grab)}`);
      const active = await prisma.bookingSeat.count({ where: { seatId: x.seat.id, active: true } });
      if (active > 1) problems.push(`seat ${x.seat.label} is in ${active} active bookings`);
      return { outcome, problems };
    },
  },
];

// ---------------------------------------------------------------------------
// Setup and cleanup
// ---------------------------------------------------------------------------
async function removeRaceUsers() {
  const users = await prisma.user.findMany({ where: { email: { endsWith: RACE_DOMAIN } }, select: { id: true } });
  if (!users.length) return 0;
  const ids = users.map((u) => u.id);
  const bookings = await prisma.booking.findMany({
    where: { userId: { in: ids } },
    select: { userId: true, showId: true, status: true, seats: { select: { seatId: true } } },
  });
  // Seat locks in Redis, then the seats these users bought go back on sale.
  for (const b of bookings) {
    await unlockSeats({ showId: b.showId, seatIds: b.seats.map((s) => s.seatId), owner: b.userId });
  }
  const sold = bookings.filter((b) => b.status === 'CONFIRMED').flatMap((b) => b.seats.map((s) => s.seatId));
  const payments = await prisma.payment.findMany({ where: { userId: { in: ids } }, select: { id: true } });
  await prisma.$transaction([
    prisma.seat.updateMany({ where: { id: { in: sold } }, data: { status: 'AVAILABLE' } }),
    prisma.simGatewayCharge.deleteMany({ where: { idempotencyKey: { in: payments.map((p) => p.id) } } }),
    prisma.payment.deleteMany({ where: { userId: { in: ids } } }),
    prisma.booking.deleteMany({ where: { userId: { in: ids } } }),
  ]);
  const { count } = await prisma.user.deleteMany({ where: { id: { in: ids } } });
  return count;
}

async function createUsers(n) {
  const tag = Math.random().toString(36).slice(2, 6);
  await prisma.user.createMany({
    data: Array.from({ length: n }, (_, i) => ({
      email: `pay_${tag}_${i}${RACE_DOMAIN}`,
      username: `p${tag}${i}`.slice(0, 12),
      passwordHash: '!', // not a valid hash: these accounts can never log in
    })),
  });
  const users = await prisma.user.findMany({
    where: { email: { startsWith: `pay_${tag}_`, endsWith: RACE_DOMAIN } },
    select: { id: true, username: true },
  });
  return users.map((u) => ({ ...u, token: tokenFor(u) }));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const health = await fetch(`${BASE}/health`).then((r) => r.json()).catch(() => null);
  if (!health?.ok) throw new Error(`Server not reachable at ${BASE}. Start it with: PAYMENT_GATEWAY=simulated npm run dev`);
  await connectRedis();

  const leftovers = await removeRaceUsers();
  if (leftovers) console.log(`(removed ${leftovers} users left over from an earlier run)`);

  const needed = scenarios.reduce((n, s) => n + s.users * ROUNDS, 0);
  if (needed > 9000) throw new Error('Too many rounds');
  process.stdout.write(`Creating ${needed} test users... `);
  const pool = await createUsers(needed);
  console.log('done');

  let failed = 0;
  try {
    console.log(`\n${ROUNDS} rounds of each scenario, show ${SHOW}, ${BASE}`);
    for (const s of scenarios) {
      const outcomes = {};
      const problems = [];
      const t0 = performance.now();
      for (let r = 0; r < ROUNDS; r++) {
        const users = pool.splice(0, s.users);
        const result = await s.round(users);
        outcomes[result.outcome] = (outcomes[result.outcome] || 0) + 1;
        for (const p of result.problems) problems.push(`round ${r + 1}: ${p}`);
      }
      failed += problems.length;
      console.log(`\n${s.id}  ${s.name}  (${Math.round(performance.now() - t0)} ms)`);
      for (const [outcome, n] of Object.entries(outcomes)) console.log(`   ${String(n).padStart(4)}  ${outcome}`);
      console.log(problems.length ? problems.map((p) => `   FAIL ${p}`).join('\n') : '   ok');
    }

    // Across everything the test did: no seat sold twice.
    const twice = await prisma.$queryRaw`
      SELECT seat_id FROM booking_seats WHERE active GROUP BY seat_id HAVING count(*) > 1`;
    console.log(`\nSeats in more than one active booking: ${twice.length}`);
    failed += twice.length;

    console.log(failed ? `\nFAIL: ${failed} problem(s) found.` : '\nPASS: no money lost or taken twice, no seat sold twice.');
    process.exitCode = failed ? 1 : 0;
  } finally {
    const removed = await removeRaceUsers();
    console.log(`\nCleanup: removed ${removed} test users, their bookings and payments; their seats are on sale again.`);
  }
}

main()
  .catch((err) => {
    console.error(`\nError: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => Promise.allSettled([prisma.$disconnect(), closeRedis()]));
