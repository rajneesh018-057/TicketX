/**
 * Releases holds whose payment window has passed.
 *
 * Safe to run on every API instance at once: FOR UPDATE SKIP LOCKED makes each
 * instance claim a different batch, and it skips bookings that a payment
 * request currently has locked (that request decides the outcome).
 *
 * Redis locks also expire on their own via TTL; this job is what frees the
 * seats in Postgres and tells connected clients.
 */
const { prisma } = require('../db/prisma');
const seatLock = require('../redis/seatLock');
const { emitSeatsChanged } = require('../realtime');
const config = require('../config');

const BATCH_SIZE = 200;

async function expireDueBookings() {
  const expired = await prisma.$transaction(async (tx) => {
    const bookings = await tx.$queryRaw`
      WITH due AS (
        SELECT id FROM bookings
        WHERE status = 'PENDING' AND expires_at <= now()
        ORDER BY expires_at
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE bookings b SET status = 'EXPIRED', updated_at = now()
      FROM due WHERE b.id = due.id
      RETURNING b.id::text AS id, b.show_id AS "showId"`;
    if (!bookings.length) return [];

    const ids = bookings.map((b) => b.id);
    const seats = await tx.$queryRaw`
      UPDATE booking_seats SET active = false
      WHERE booking_id = ANY(${ids}::uuid[]) AND active
      RETURNING booking_id::text AS "bookingId", seat_id AS "seatId"`;

    return bookings.map((b) => ({
      ...b,
      seatIds: seats.filter((s) => s.bookingId === b.id).map((s) => s.seatId),
    }));
  });

  for (const b of expired) {
    await seatLock.release(b.showId, b.seatIds, b.id);
    emitSeatsChanged(b.showId, b.seatIds, 'AVAILABLE');
  }
  return expired.length;
}

async function purgeOldIdempotencyKeys() {
  const cutoff = new Date(Date.now() - config.idempotencyRetentionHours * 3600 * 1000);
  await prisma.idempotencyKey.deleteMany({ where: { createdAt: { lt: cutoff } } });
}

function startExpiryWorker() {
  let running = false;
  let ticks = 0;

  const timer = setInterval(async () => {
    if (running) return; // never overlap sweeps on one instance
    running = true;
    try {
      const n = await expireDueBookings();
      if (n) console.log(`[expiry] expired ${n} booking(s)`);
      if (++ticks % 720 === 0) await purgeOldIdempotencyKeys(); // roughly hourly at 5s
    } catch (err) {
      console.error('[expiry] sweep failed', err);
    } finally {
      running = false;
    }
  }, config.expirySweepMs);

  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { startExpiryWorker, expireDueBookings };
