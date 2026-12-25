/**
 * Shared pieces of the race tests (paymentRace.js, expiryRace.js): options,
 * HTTP calls as a user, throwaway users, and the money and seat checks.
 *
 * Throwaway users are created directly in the database (registering is rate
 * limited) and are recognised by their email domain, so a test can always
 * remove what it, or an earlier run that crashed, left behind.
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../src/config');
const { prisma } = require('../src/db/prisma');
const { connectRedis, closeRedis } = require('../src/redis/client');
const { unlockSeats } = require('../src/redis/seatLocks');

const argv = process.argv.slice(2);
/** The value after --name on the command line, or fallback. */
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
/** An integer option within [min, max], or exit with a message. */
function intOpt(name, fallback, min, max, unit = '') {
  const n = Number(opt(name, fallback));
  if (!Number.isInteger(n) || n < min || n > max) {
    console.error(`--${name} must be between ${min} and ${max}${unit}`);
    process.exit(1);
  }
  return n;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** "200", or "409 ALREADY_PAID_REFUNDED": how a response is counted. */
const label = (r) => (r.body?.error ? `${r.status} ${r.body.error.code}` : String(r.status));

const tokenFor = (user) =>
  jwt.sign({ username: user.username }, config.auth.accessTokenSecret, {
    algorithm: 'HS256',
    subject: user.id,
    issuer: 'ticketx',
    expiresIn: '30m',
  });

/**
 * The helpers for one test run.
 *   domain  email domain of its throwaway users, e.g. '@payrace.ticketx.local'
 *   prefix  start of their emails and usernames, e.g. 'pay'
 */
function createKit({ domain, prefix }) {
  const BASE = opt('url', `http://localhost:${config.port}`).replace(/\/$/, '');
  const SHOW = intOpt('show', 1, 1, 1_000_000);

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

  const hold = (token, seatId) => call('POST', `/api/shows/${SHOW}/holds`, token, { seatIds: [seatId] });
  const start = (token, bookingId) =>
    call('POST', `/api/bookings/${bookingId}/payments`, token, undefined, { 'idempotency-key': crypto.randomUUID() });
  const charge = (token, bookingId, paymentId, testToken = 'tok_success') =>
    call('POST', `/api/bookings/${bookingId}/payments/${paymentId}/charge`, token, { token: testToken });
  const cancel = (token, bookingId) => call('POST', `/api/bookings/${bookingId}/cancel`, token);

  /** A free seat. `taken` (seat ids) are skipped: seats a round already chose but hasn't held yet. */
  async function freeSeat(taken = new Set()) {
    const map = await fetch(`${BASE}/api/shows/${SHOW}/seats`).then((r) => r.json());
    if (!map.seats) throw new Error(`Could not load show ${SHOW}: ${JSON.stringify(map)}`);
    const seat = map.seats.find((s) => s.status === 'AVAILABLE' && !taken.has(s.id));
    if (!seat) throw new Error(`No available seat left in show ${SHOW}. Try --show or fewer --rounds.`);
    return seat;
  }

  /** Holds a free seat and starts paying for it. */
  async function holdAndStart(user, taken) {
    const seat = await freeSeat(taken);
    taken?.add(seat.id);
    const h = await hold(user.token, seat.id);
    if (h.status !== 201) throw new Error(`hold failed: ${label(h)}`);
    const s = await start(user.token, h.body.booking.id);
    if (s.status !== 201) throw new Error(`starting the payment failed: ${label(s)}`);
    if (s.body.checkout.provider !== 'simulated') {
      throw new Error('The server takes real payments. Restart it with PAYMENT_GATEWAY=simulated to run this test.');
    }
    return { seat, bookingId: h.body.booking.id, paymentId: s.body.checkout.paymentId };
  }

  async function checkServer() {
    const health = await fetch(`${BASE}/health`).then((r) => r.json()).catch(() => null);
    if (!health?.ok) throw new Error(`Server not reachable at ${BASE}. Start it with: PAYMENT_GATEWAY=simulated npm run dev`);
  }

  async function removeRaceUsers() {
    const users = await prisma.user.findMany({ where: { email: { endsWith: domain } }, select: { id: true } });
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
        email: `${prefix}_${tag}_${i}${domain}`,
        username: `${prefix[0]}${tag}${i}`.slice(0, 12),
        passwordHash: '!', // not a valid hash: these accounts can never log in
      })),
    });
    const users = await prisma.user.findMany({
      where: { email: { startsWith: `${prefix}_${tag}_`, endsWith: domain } },
      select: { id: true, username: true },
    });
    return users.map((u) => ({ ...u, token: tokenFor(u) }));
  }

  /**
   * Runs every scenario for `rounds` rounds, prints the outcomes, checks that no
   * seat ended in two active bookings, and cleans up. Sets process.exitCode.
   * A scenario: { id, name, users, async round(users) -> { outcome, problems } }.
   */
  async function run({ scenarios, rounds, intro, pass }) {
    await checkServer();
    await connectRedis();

    const leftovers = await removeRaceUsers();
    if (leftovers) console.log(`(removed ${leftovers} users left over from an earlier run)`);

    const needed = scenarios.reduce((n, s) => n + s.users * rounds, 0);
    if (needed > 9000) throw new Error('Too many rounds');
    process.stdout.write(`Creating ${needed} test users... `);
    const pool = await createUsers(needed);
    console.log('done');

    let failed = 0;
    try {
      console.log(`\n${rounds} rounds of each scenario, show ${SHOW}, ${BASE}${intro ? `\n${intro}` : ''}`);
      for (const s of scenarios) {
        const outcomes = {};
        const problems = [];
        const t0 = performance.now();
        for (let r = 0; r < rounds; r++) {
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

      console.log(failed ? `\nFAIL: ${failed} problem(s) found.` : `\nPASS: ${pass}`);
      process.exitCode = failed ? 1 : 0;
    } finally {
      const removed = await removeRaceUsers();
      console.log(`\nCleanup: removed ${removed} test users, their bookings and payments; their seats are on sale again.`);
    }
  }

  /** Runs main, reports an error, and always disconnects. */
  function main(fn) {
    fn()
      .catch((err) => {
        console.error(`\nError: ${err.message}`);
        process.exitCode = 1;
      })
      .finally(() => Promise.allSettled([prisma.$disconnect(), closeRedis()]));
  }

  return { BASE, SHOW, call, hold, start, charge, cancel, freeSeat, holdAndStart, createUsers, removeRaceUsers, run, main };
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

/**
 * The seat rule: a CONFIRMED booking's seat is BOOKED and held; a CANCELLED or
 * EXPIRED one lets go of it.
 */
function checkSeats({ booking }) {
  const problems = [];
  const closed = booking.status === 'CANCELLED' || booking.status === 'EXPIRED';
  for (const bs of booking.seats) {
    if (booking.status === 'CONFIRMED' && !(bs.active && bs.seat.status === 'BOOKED')) problems.push(`seat ${bs.seat.label} not BOOKED`);
    if (closed && bs.active) problems.push(`${booking.status.toLowerCase()} booking still holds ${bs.seat.label}`);
  }
  return problems;
}

module.exports = { opt, intOpt, sleep, label, tokenFor, createKit, stateOf, checkMoney, checkSeats };
