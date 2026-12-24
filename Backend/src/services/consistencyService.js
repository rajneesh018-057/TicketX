/**
 * Consistency check and repair (phase 6).
 *
 * The database's own rules (unique indexes, CHECK constraints) already make the
 * worst states impossible: a seat in two active bookings, two successful
 * payments for one booking. This looks for the rest: states that no code path
 * should leave behind, but a bug, a crash between two steps, or a manual edit
 * could. Each check is a query; each finding is either
 *
 *   repaired      mechanical and safe to fix: seat status out of line with the
 *                 bookings, seats still attached to a cancelled or expired
 *                 booking, stale Redis seat locks. Fixed when `repair` is set.
 *   needs person  anything about money, or where the right fix depends on what
 *                 actually happened. Reported, never changed automatically.
 *
 * Repairs are safe while the app is running: each one locks the row it fixes
 * (the same locks paying, cancelling and expiring take), checks again with a
 * fresh read, and only then changes it. Something that was mid-way when the
 * check ran is therefore not "fixed" against a change that just committed.
 *
 * Runs every config.consistency.checkEveryMs on the server (with repair), and
 * as `npm run check:consistency` (report only; `-- --fix` to repair).
 */
const config = require('../config');
const { prisma } = require('../db/prisma');
const { redis, isRedisReady } = require('../redis/client');
const { unlockSeats } = require('../redis/seatLocks');
const { broadcastSeats } = require('../realtime/socket');

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };
const SAMPLE = 5;

// ---------------------------------------------------------------------------
// Seats (repairable)
// ---------------------------------------------------------------------------

/** Active booking_seats of CANCELLED or EXPIRED bookings: the seat can't be held again. */
async function seatsHeldByClosedBookings({ repair }) {
  const rows = await prisma.$queryRaw`
    SELECT bs.booking_id::text AS "bookingId", bs.seat_id AS "seatId", b.show_id AS "showId", b.status::text AS status
    FROM booking_seats bs JOIN bookings b ON b.id = bs.booking_id
    WHERE bs.active AND b.status IN ('CANCELLED', 'EXPIRED')
    ORDER BY bs.seat_id`;
  let repaired = 0;
  if (repair) {
    for (const bookingId of new Set(rows.map((r) => r.bookingId))) {
      const freed = await prisma.$transaction(async (tx) => {
        const [b] = await tx.$queryRaw`SELECT status::text AS status, show_id AS "showId" FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
        if (!['CANCELLED', 'EXPIRED'].includes(b.status)) return null;
        const seats = await tx.bookingSeat.updateManyAndReturn({ where: { bookingId, active: true }, data: { active: false }, select: { seatId: true } });
        return { showId: b.showId, seatIds: seats.map((s) => s.seatId) };
      }, TX_OPTIONS);
      if (freed?.seatIds.length) {
        repaired += freed.seatIds.length;
        broadcastSeats(freed.showId, freed.seatIds, 'AVAILABLE');
      }
    }
  }
  return finding('seats_held_by_closed_booking', 'repaired', rows, repaired, (r) => `seat ${r.seatId} still in ${r.status} booking ${r.bookingId}`);
}

/**
 * Seat status out of line with the bookings: BOOKED with no paid booking (it
 * can never be sold again), or in a paid booking but not BOOKED (it could be
 * sold twice once that booking's hold row is gone).
 */
async function seatStatusMismatches({ repair }) {
  const rows = await prisma.$queryRaw`
    SELECT s.id AS "seatId", s.show_id AS "showId", s.status::text AS status,
           EXISTS (SELECT 1 FROM booking_seats bs JOIN bookings b ON b.id = bs.booking_id
                   WHERE bs.seat_id = s.id AND bs.active AND b.status = 'CONFIRMED') AS sold
    FROM seats s
    WHERE (s.status = 'BOOKED') <> EXISTS (
      SELECT 1 FROM booking_seats bs JOIN bookings b ON b.id = bs.booking_id
      WHERE bs.seat_id = s.id AND bs.active AND b.status = 'CONFIRMED')
    ORDER BY s.id`;
  let repaired = 0;
  if (repair) {
    for (const row of rows) {
      const fixed = await prisma.$transaction(async (tx) => {
        // Wait for anyone changing this seat, then look again with a fresh read.
        await tx.$queryRaw`SELECT id FROM seats WHERE id = ${row.seatId} FOR UPDATE`;
        const [now] = await tx.$queryRaw`
          SELECT s.status::text AS status,
                 EXISTS (SELECT 1 FROM booking_seats bs JOIN bookings b ON b.id = bs.booking_id
                         WHERE bs.seat_id = s.id AND bs.active AND b.status = 'CONFIRMED') AS sold
          FROM seats s WHERE s.id = ${row.seatId}`;
        const want = now.sold ? 'BOOKED' : 'AVAILABLE';
        if (now.status === want) return null;
        await tx.seat.update({ where: { id: row.seatId }, data: { status: want } });
        return want;
      }, TX_OPTIONS);
      if (fixed) {
        repaired++;
        broadcastSeats(row.showId, [row.seatId], fixed);
      }
    }
  }
  return finding('seat_status_mismatch', 'repaired', rows, repaired, (r) =>
    r.sold ? `seat ${r.seatId} is in a paid booking but ${r.status}` : `seat ${r.seatId} is BOOKED with no paid booking`);
}

// ---------------------------------------------------------------------------
// Redis seat locks (repairable)
// ---------------------------------------------------------------------------

/**
 * Redis seat locks that no hold stands behind: they turn people away from a
 * free seat until they expire, or forever if they have no expiry. Locks younger
 * than `lockMinAgeMs` are left alone: a hold may be being written right now.
 */
async function staleSeatLocks({ repair, lockMinAgeMs = 30_000 }) {
  if (!isRedisReady()) return { kind: 'stale_seat_locks', action: 'repaired', count: 0, repaired: 0, sample: [], skipped: 'Redis is down' };
  const locks = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', 'seatlock:*', 'COUNT', 500);
    cursor = next;
    for (const key of keys) {
      const m = /^seatlock:\{show:(\d+)\}:(\d+)$/.exec(key);
      if (!m) continue;
      const [value, pttl] = await Promise.all([redis.get(key), redis.pttl(key)]);
      if (value === null) continue; // expired meanwhile
      const age = pttl < 0 ? Infinity : config.booking.holdTtlMs - pttl;
      if (age < lockMinAgeMs) continue;
      locks.push({ key, showId: Number(m[1]), seatId: Number(m[2]), value, userId: value.split(':')[0], noExpiry: pttl === -1 });
    }
  } while (cursor !== '0');

  const stale = [];
  for (const lock of locks) {
    const behind = await prisma.$queryRaw`
      SELECT 1 FROM booking_seats bs JOIN bookings b ON b.id = bs.booking_id
      WHERE bs.seat_id = ${lock.seatId} AND bs.active AND b.user_id::text = ${lock.userId}
        AND b.status IN ('PENDING', 'CONFIRMED')
      LIMIT 1`;
    if (!behind.length || lock.noExpiry) stale.push(lock);
  }
  let repaired = 0;
  if (repair) {
    // The full value as owner: only this exact lock is deleted, not a newer one.
    for (const lock of stale) repaired += await unlockSeats({ showId: lock.showId, seatIds: [lock.seatId], owner: lock.value });
  }
  return finding('stale_seat_locks', 'repaired', stale, repaired, (l) => `${l.key}${l.noExpiry ? ' (no expiry)' : ''}`);
}

// ---------------------------------------------------------------------------
// Money and bookings (reported only)
// ---------------------------------------------------------------------------

const reported = (kind, query, describe) => async () => finding(kind, 'needs person', await query(), 0, describe);

const confirmedWithoutPayment = reported(
  'confirmed_without_payment',
  () => prisma.$queryRaw`
    SELECT b.id::text AS id FROM bookings b
    WHERE b.status = 'CONFIRMED' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.booking_id = b.id AND p.status = 'SUCCEEDED')`,
  (r) => `booking ${r.id} is CONFIRMED with no successful payment`,
);

const moneyWithoutBooking = reported(
  'money_kept_without_booking',
  () => prisma.$queryRaw`
    SELECT p.id::text AS id, b.status::text AS status FROM payments p JOIN bookings b ON b.id = p.booking_id
    WHERE p.status = 'SUCCEEDED' AND b.status <> 'CONFIRMED'`,
  (r) => `payment ${r.id} kept money for a ${r.status} booking`,
);

const confirmedWithoutSeats = reported(
  'confirmed_without_seats',
  () => prisma.$queryRaw`
    SELECT b.id::text AS id FROM bookings b
    WHERE b.status = 'CONFIRMED' AND NOT EXISTS (SELECT 1 FROM booking_seats bs WHERE bs.booking_id = b.id AND bs.active)`,
  (r) => `booking ${r.id} is CONFIRMED with no seats`,
);

const refundsOwedLong = reported(
  'refund_owed_long',
  () => prisma.$queryRaw`
    SELECT id::text AS id, updated_at AS since FROM payments
    WHERE status = 'REFUNDING' AND updated_at < now() - interval '15 minutes'`,
  (r) => `payment ${r.id} has owed a refund since ${r.since.toISOString()} (the retry loop keeps trying)`,
);

const paymentsOpenLong = reported(
  'payment_open_long',
  () => prisma.$queryRaw`
    SELECT id::text AS id, created_at AS since FROM payments
    WHERE status = 'PROCESSING' AND created_at < now() - ${2 * config.payments.abandonAfterMs} * interval '1 millisecond'`,
  (r) => `payment ${r.id} has been open since ${r.since.toISOString()} (the gateway could not settle it)`,
);

const unrecordedCharges = reported(
  'gateway_charge_not_recorded',
  () => prisma.$queryRaw`
    SELECT c.id, c.idempotency_key AS "paymentId" FROM sim_gateway_charges c
    LEFT JOIN payments p ON p.id::text = c.idempotency_key
    WHERE (p.id IS NULL OR p.charge_id IS DISTINCT FROM c.id)
      AND c.created_at < now() - interval '5 minutes'`,
  (r) => `simulated gateway charge ${r.id} is not recorded on payment ${r.paymentId}`,
);

// ---------------------------------------------------------------------------

function finding(kind, action, rows, repaired, describe) {
  return { kind, action, count: rows.length, repaired, sample: rows.slice(0, SAMPLE).map(describe) };
}

/**
 * Runs every check. With `repair`, fixes the repairable ones.
 * Returns { checkedAt, findings: [{ kind, action, count, repaired, sample }], needsPerson, repaired }.
 */
async function checkConsistency({ repair = false, lockMinAgeMs } = {}) {
  const findings = [];
  // Seats attached to closed bookings first: freeing them can make a seat's status wrong, which the next check fixes.
  findings.push(await seatsHeldByClosedBookings({ repair }));
  findings.push(await seatStatusMismatches({ repair }));
  findings.push(await staleSeatLocks({ repair, lockMinAgeMs }));
  for (const check of [confirmedWithoutPayment, moneyWithoutBooking, confirmedWithoutSeats, refundsOwedLong, paymentsOpenLong, unrecordedCharges]) {
    findings.push(await check());
  }
  return {
    checkedAt: new Date(),
    findings,
    repaired: findings.reduce((n, f) => n + f.repaired, 0),
    needsPerson: findings.filter((f) => f.action === 'needs person').reduce((n, f) => n + f.count, 0),
  };
}

/** Checks and repairs every `everyMs`, logging only what it finds. Returns a function that stops it. */
function startConsistencyChecks({ everyMs = config.consistency.checkEveryMs } = {}) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const report = await checkConsistency({ repair: true });
      for (const f of report.findings.filter((x) => x.count)) {
        const log = f.action === 'needs person' ? console.error : console.warn;
        log(`[consistency] ${f.kind}: ${f.count} found${f.action === 'repaired' ? `, ${f.repaired} repaired` : ', NEEDS A PERSON'}: ${f.sample.join('; ')}`);
      }
    } catch (err) {
      console.error(`[consistency] check failed, will try again: ${err.message}`);
    } finally {
      running = false;
    }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { checkConsistency, startConsistencyChecks };
