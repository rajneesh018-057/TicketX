/**
 * Releasing holds that ran out (phase 6).
 *
 * A PENDING booking holds its seats until expires_at. Before phase 6 the seats
 * stayed blocked after that until the customer pressed Release. Now a sweep,
 * every config.booking.expirySweepMs, marks such bookings EXPIRED and frees
 * their seats, exactly like a release: booking_seats become inactive, everyone
 * watching the show sees the seats free up, and the Redis seat locks go.
 *
 * A hold with a payment still open (PROCESSING) is given
 * config.booking.paymentGraceMs more: the customer may have paid at the last
 * second, and confirming takes a moment.
 *
 * Safe with payments, cancels and several servers at once: each booking row is
 * locked (FOR UPDATE SKIP LOCKED) while it is expired, the same lock confirming
 * and cancelling take. A booking another request is working on is skipped and
 * looked at again next sweep, and no two servers expire the same booking. Money
 * that arrives for a booking after it expired is refunded (paymentService.settle).
 */
const { prisma } = require('../db/prisma');
const config = require('../config');
const { unlockSeats } = require('../redis/seatLocks');
const { broadcastSeats } = require('../realtime/socket');

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

/**
 * Expires up to `limit` holds that ran out by `now`.
 * Returns the bookings expired: [{ id, showId, userId, seatIds }].
 */
async function expireHolds({ now = new Date(), limit = 100 } = {}) {
  const graceEnd = new Date(now.getTime() - config.booking.paymentGraceMs);
  const expired = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw`
      SELECT b.id::text AS id, b.show_id AS "showId", b.user_id::text AS "userId"
      FROM bookings b
      WHERE b.status = 'PENDING'
        AND b.expires_at <= ${now}
        AND (
          b.expires_at <= ${graceEnd}
          OR NOT EXISTS (SELECT 1 FROM payments p WHERE p.booking_id = b.id AND p.status = 'PROCESSING')
        )
      ORDER BY b.expires_at
      LIMIT ${limit}
      FOR UPDATE OF b SKIP LOCKED`;
    if (!rows.length) return [];

    const ids = rows.map((r) => r.id);
    const freed = await tx.bookingSeat.updateManyAndReturn({
      where: { bookingId: { in: ids }, active: true },
      data: { active: false },
      select: { bookingId: true, seatId: true },
    });
    await tx.booking.updateMany({ where: { id: { in: ids } }, data: { status: 'EXPIRED' } });
    return rows.map((r) => ({
      ...r,
      seatIds: freed.filter((f) => f.bookingId === r.id).map((f) => f.seatId).sort((a, b) => a - b),
    }));
  }, TX_OPTIONS);

  // After the commit, like a release: tell the watchers, then drop the Redis locks.
  const byShow = new Map();
  for (const b of expired) byShow.set(b.showId, [...(byShow.get(b.showId) ?? []), ...b.seatIds]);
  for (const [showId, seatIds] of byShow) broadcastSeats(showId, seatIds.sort((a, b) => a - b), 'AVAILABLE');
  for (const b of expired) await unlockSeats({ showId: b.showId, seatIds: b.seatIds, owner: b.userId });
  return expired;
}

/** Expires every hold that ran out, in batches. Returns how many. */
async function sweepExpiredHolds({ batch = 100 } = {}) {
  let total = 0;
  for (;;) {
    const expired = await expireHolds({ limit: batch });
    total += expired.length;
    if (expired.length < batch) return total;
  }
}

/** Sweeps now, then every `everyMs`. Returns a function that stops it. */
function startHoldExpiry({ everyMs = config.booking.expirySweepMs } = {}) {
  let running = false;
  const sweep = async () => {
    if (running) return;
    running = true;
    try {
      const n = await sweepExpiredHolds();
      if (n) console.log(`[expiry] released ${n} hold(s) that ran out`);
    } catch (err) {
      console.error(`[expiry] sweep failed, will try again: ${err.message}`);
    } finally {
      running = false;
    }
  };
  sweep();
  const timer = setInterval(sweep, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { expireHolds, sweepExpiredHolds, startHoldExpiry };
