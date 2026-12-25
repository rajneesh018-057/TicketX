/**
 * Shows for admins (phase 7): every show (past ones too) with its sales,
 * creating a show with its seat grid, and editing a show.
 *
 * The seat grid is fixed when a show is created: seats are what bookings point
 * to, so rows and seats per row can't change afterwards.
 *
 * Cancelling a show (cancelShow) takes it off sale, releases its holds,
 * cancels its paid bookings and refunds them. It can't be undone.
 *
 * Pictures must be our own uploads (src/storage/showImages.js) or TMDB images
 * (src/catalog/tmdb.js): the site never shows a picture from anywhere else.
 */
const { prisma } = require('../db/prisma');
const config = require('../config');
const { badRequest, notFound, conflict } = require('../utils/errors');
const { pathOf, deleteShowImage } = require('../storage/showImages');
const { isTmdbImageUrl } = require('../catalog/tmdb');
const { unlockSeats } = require('../redis/seatLocks');
const { broadcastShowCancelled } = require('../realtime/socket');
const { REFUND_REASONS, tryRefund } = require('../payments/refunds');

const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 };
// Refunds sent at once after a cancel (each is a call to Razorpay).
const REFUND_CONCURRENCY = 5;

const ROW_LABELS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LIMITS = {
  title: 120,
  venue: 120,
  description: 2000,
  cancelReason: 300,
  rows: ROW_LABELS.length,
  seatsPerRow: 40,
  // In paise: Razorpay's smallest payment is ₹1; ₹50,000 a seat is plenty.
  minPriceMinor: 100,
  maxPriceMinor: 5_000_000,
  // How far ahead a show can be scheduled.
  maxDaysAhead: 730,
};

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const FIELDS = ['title', 'venue', 'startsAt', 'priceMinor', 'imageUrl', 'posterUrl', 'description', 'tmdbId'];
const LAYOUT = ['rows', 'seatsPerRow'];

// ---- validation -------------------------------------------------------------

function text(value, name, max) {
  if (typeof value !== 'string' || !value.trim()) throw badRequest(`${name} is required`);
  const v = value.trim().replace(/\s+/g, ' ');
  if (v.length > max) throw badRequest(`${name}: at most ${max} characters`);
  return v;
}

function optionalText(value, name, max) {
  if (value === null || (typeof value === 'string' && !value.trim())) return null;
  if (typeof value !== 'string') throw badRequest(`${name} must be text or null`);
  const v = value.trim();
  if (v.length > max) throw badRequest(`${name}: at most ${max} characters`);
  return v;
}

function intBetween(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw badRequest(`${name} must be a whole number from ${min} to ${max}`);
  return value;
}

/** A time with its time zone (e.g. 2027-01-05T18:30:00+05:30), in the future. */
function futureTime(value, name) {
  if (typeof value !== 'string' || !ISO_RE.test(value)) {
    throw badRequest(`${name} must be a date and time with its time zone, like 2027-01-05T18:30:00+05:30`);
  }
  // new Date() rolls 30 February over to 2 March, so check the day and time ourselves.
  const [y, mo, d, h, mi] = value.match(/\d+/g).map(Number);
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const t = new Date(value);
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth || h > 23 || mi > 59 || Number.isNaN(t.getTime())) {
    throw badRequest(`${name} is not a real date`);
  }
  if (t.getTime() <= Date.now()) throw badRequest(`${name} must be in the future`);
  if (t.getTime() > Date.now() + LIMITS.maxDaysAhead * 24 * 60 * 60 * 1000) {
    throw badRequest(`${name} must be within ${LIMITS.maxDaysAhead} days`);
  }
  return t;
}

/** Our uploaded photo or a TMDB image, or null to remove it. */
function pictureUrl(value, name) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !(pathOf(value) || isTmdbImageUrl(value))) {
    throw badRequest(`${name} must be a photo uploaded here (POST /api/admin/show-images) or a TMDB image`);
  }
  return value;
}

function optionalTmdbId(value) {
  if (value === null) return null;
  if (!Number.isInteger(value) || value < 1) throw badRequest('tmdbId must be a positive integer or null');
  return value;
}

function checkKeys(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Send a JSON object');
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length) throw badRequest(`Unknown field(s): ${unknown.join(', ')}`, { allowed });
}

/** The optional fields present in body, validated. */
function optionalFields(body) {
  const data = {};
  if (body.imageUrl !== undefined) data.imageUrl = pictureUrl(body.imageUrl, 'imageUrl');
  if (body.posterUrl !== undefined) data.posterUrl = pictureUrl(body.posterUrl, 'posterUrl');
  if (body.description !== undefined) data.description = optionalText(body.description, 'description', LIMITS.description);
  if (body.tmdbId !== undefined) data.tmdbId = optionalTmdbId(body.tmdbId);
  return data;
}

function parseCreate(body) {
  checkKeys(body, [...FIELDS, ...LAYOUT]);
  return {
    data: {
      title: text(body.title, 'title', LIMITS.title),
      venue: text(body.venue, 'venue', LIMITS.venue),
      startsAt: futureTime(body.startsAt, 'startsAt'),
      priceMinor: intBetween(body.priceMinor, 'priceMinor (paise)', LIMITS.minPriceMinor, LIMITS.maxPriceMinor),
      ...optionalFields(body),
    },
    rows: intBetween(body.rows, 'rows', 1, LIMITS.rows),
    seatsPerRow: intBetween(body.seatsPerRow, 'seatsPerRow', 1, LIMITS.seatsPerRow),
  };
}

function parseEdit(body) {
  if (body && typeof body === 'object' && LAYOUT.some((k) => k in body)) {
    throw badRequest("The seat layout can't change after a show is created");
  }
  checkKeys(body, FIELDS);
  const data = optionalFields(body);
  if (body.title !== undefined) data.title = text(body.title, 'title', LIMITS.title);
  if (body.venue !== undefined) data.venue = text(body.venue, 'venue', LIMITS.venue);
  if (body.startsAt !== undefined) data.startsAt = futureTime(body.startsAt, 'startsAt');
  if (body.priceMinor !== undefined) {
    data.priceMinor = intBetween(body.priceMinor, 'priceMinor (paise)', LIMITS.minPriceMinor, LIMITS.maxPriceMinor);
  }
  if (!Object.keys(data).length) throw badRequest('Nothing to change', { allowed: FIELDS });
  return data;
}

// ---- sales ------------------------------------------------------------------

/** Seats and money for these shows, keyed by show id. */
async function salesFor(showIds) {
  const where = { showId: { in: showIds } };
  const [seats, booked, held, confirmed, refunded] = await Promise.all([
    prisma.seat.groupBy({ by: ['showId'], where, _count: { _all: true } }),
    prisma.seat.groupBy({ by: ['showId'], where: { ...where, status: 'BOOKED' }, _count: { _all: true } }),
    prisma.seat.groupBy({
      by: ['showId'],
      where: { ...where, status: 'AVAILABLE', bookingSeats: { some: { active: true } } },
      _count: { _all: true },
    }),
    prisma.booking.groupBy({ by: ['showId'], where: { ...where, status: 'CONFIRMED' }, _count: { _all: true }, _sum: { amountMinor: true } }),
    // Refunds by show: payments that went back (or are going back) to customers.
    prisma.$queryRaw`
      SELECT b.show_id AS "showId", COALESCE(SUM(p.amount_minor), 0)::int AS "refundedMinor",
             COUNT(*) FILTER (WHERE p.status = 'REFUNDING')::int AS "refundsPending"
      FROM payments p JOIN bookings b ON b.id = p.booking_id
      WHERE b.show_id = ANY(${showIds}::int[]) AND p.status IN ('REFUNDING', 'REFUNDED')
      GROUP BY b.show_id`,
  ]);

  const byShow = new Map(
    showIds.map((id) => [id, { totalSeats: 0, bookedSeats: 0, heldSeats: 0, availableSeats: 0, confirmedBookings: 0, revenueMinor: 0, refundedMinor: 0, refundsPending: 0 }]),
  );
  for (const r of seats) byShow.get(r.showId).totalSeats = r._count._all;
  for (const r of booked) byShow.get(r.showId).bookedSeats = r._count._all;
  for (const r of held) byShow.get(r.showId).heldSeats = r._count._all;
  for (const r of confirmed) {
    const s = byShow.get(r.showId);
    s.confirmedBookings = r._count._all;
    s.revenueMinor = r._sum.amountMinor ?? 0;
  }
  for (const r of refunded) Object.assign(byShow.get(r.showId), { refundedMinor: r.refundedMinor, refundsPending: r.refundsPending });
  for (const s of byShow.values()) s.availableSeats = s.totalSeats - s.bookedSeats - s.heldSeats;
  return byShow;
}

// ---- reads ------------------------------------------------------------------

/** Every show, upcoming first (soonest first), then past ones (latest first), with sales. */
async function listShows() {
  const shows = await prisma.show.findMany({ orderBy: { startsAt: 'asc' } });
  const sales = await salesFor(shows.map((s) => s.id));
  const now = Date.now();
  const upcoming = shows.filter((s) => s.startsAt.getTime() > now);
  const past = shows.filter((s) => s.startsAt.getTime() <= now).reverse();
  return [...upcoming, ...past].map((s) => view(s, sales.get(s.id)));
}

async function getShow(showId) {
  const show = await prisma.show.findUnique({ where: { id: showId } });
  if (!show) throw notFound('Show');
  return view(show, (await salesFor([showId])).get(showId));
}

function view(show, sales) {
  return { ...show, currency: config.currency, past: show.startsAt.getTime() <= Date.now(), sales };
}

// ---- writes -----------------------------------------------------------------

async function createShow(body) {
  const { data, rows, seatsPerRow } = parseCreate(body);
  const seatData = [...ROW_LABELS.slice(0, rows)].flatMap((rowLabel) =>
    Array.from({ length: seatsPerRow }, (_, i) => ({ rowLabel, seatNumber: i + 1 })),
  );
  const show = await prisma.show.create({ data: { ...data, seats: { createMany: { data: seatData } } } });
  return getShow(show.id);
}

async function editShow(showId, body) {
  const data = parseEdit(body);
  const before = await prisma.show.findUnique({ where: { id: showId }, select: { imageUrl: true, posterUrl: true, cancelledAt: true } });
  if (!before) throw notFound('Show');
  if (before.cancelledAt) throw conflict('SHOW_CANCELLED', "A cancelled show can't be edited");
  await prisma.show.update({ where: { id: showId }, data });

  // A replaced or removed upload is deleted from Storage, unless another show still uses it.
  for (const field of ['imageUrl', 'posterUrl']) {
    const old = before[field];
    if (data[field] === undefined || !old || data[field] === old || !pathOf(old)) continue;
    const stillUsed = await prisma.show.count({ where: { OR: [{ imageUrl: old }, { posterUrl: old }] } });
    if (!stillUsed) await deleteShowImage(old);
  }
  return getShow(showId);
}

// ---- cancelling ---------------------------------------------------------------

/**
 * Cancels a show, in one transaction:
 *   - the show is marked cancelled, so it leaves the show list and no one can hold its seats;
 *   - every hold (PENDING booking) and paid booking (CONFIRMED) is cancelled and its seats freed;
 *   - each paid booking's payment is marked REFUNDING (reason SHOW_CANCELLED): the refund is owed.
 * Then, after the commit, the refunds are sent in the background; any that fail are
 * retried by the refund loop (payments/refunds.js).
 *
 * Money that arrives later for a hold cancelled here is refunded when it arrives
 * (paymentService.settle), like for any released hold.
 *
 * Cancelling a cancelled show again changes nothing and answers the same way.
 * A show that has started can't be cancelled.
 */
async function cancelShow(showId, body = {}) {
  checkKeys(body ?? {}, ['reason']);
  const reason = body?.reason === undefined ? null : optionalText(body.reason, 'reason', LIMITS.cancelReason);

  const result = await prisma.$transaction(async (tx) => {
    // FOR UPDATE waits for holds being made right now (they take KEY SHARE on
    // this row, see bookingService.createHold) and blocks new ones until we commit.
    const [show] = await tx.$queryRaw`
      SELECT starts_at AS "startsAt", cancelled_at AS "cancelledAt" FROM shows WHERE id = ${showId} FOR UPDATE`;
    if (!show) throw notFound('Show');
    if (show.cancelledAt) return { alreadyCancelled: true };
    if (show.startsAt <= new Date()) throw conflict('SHOW_STARTED', "This show has already started, so it can't be cancelled");

    await tx.show.update({ where: { id: showId }, data: { cancelledAt: new Date(), cancelReason: reason } });

    // Lock its open bookings: a payment confirming or a customer cancelling one waits for us.
    const bookings = await tx.$queryRaw`
      SELECT id::text AS id, user_id::text AS "userId", status::text AS status
      FROM bookings
      WHERE show_id = ${showId} AND status IN ('PENDING', 'CONFIRMED')
      ORDER BY id
      FOR UPDATE`;
    const ids = bookings.map((b) => b.id);
    const paidIds = bookings.filter((b) => b.status === 'CONFIRMED').map((b) => b.id);

    const owed = await tx.payment.updateManyAndReturn({
      where: { bookingId: { in: paidIds }, status: 'SUCCEEDED' },
      data: { status: 'REFUNDING', refundReason: REFUND_REASONS.SHOW_CANCELLED },
      select: { id: true },
    });
    const freed = await tx.bookingSeat.updateManyAndReturn({
      where: { bookingId: { in: ids }, active: true },
      data: { active: false },
      select: { bookingId: true, seatId: true },
    });
    await tx.seat.updateMany({ where: { showId, status: 'BOOKED' }, data: { status: 'AVAILABLE' } });
    await tx.booking.updateMany({ where: { id: { in: ids } }, data: { status: 'CANCELLED' } });

    return {
      alreadyCancelled: false,
      holdsReleased: bookings.length - paidIds.length,
      bookingsCancelled: paidIds.length,
      refundIds: owed.map((p) => p.id),
      locks: bookings.map((b) => ({ userId: b.userId, seatIds: freed.filter((f) => f.bookingId === b.id).map((f) => f.seatId) })),
    };
  }, TX_OPTIONS);

  if (!result.alreadyCancelled) {
    broadcastShowCancelled(showId);
    for (const l of result.locks) if (l.seatIds.length) await unlockSeats({ showId, seatIds: l.seatIds, owner: l.userId });
    sendRefunds(result.refundIds);
  }
  return {
    show: await getShow(showId),
    cancel: {
      alreadyCancelled: result.alreadyCancelled,
      holdsReleased: result.holdsReleased ?? 0,
      bookingsCancelled: result.bookingsCancelled ?? 0,
      refundsStarted: result.refundIds?.length ?? 0,
    },
  };
}

/** Sends refunds in the background, a few at a time. tryRefund never throws; failures stay owed and are retried. */
function sendRefunds(paymentIds) {
  if (!paymentIds.length) return;
  const queue = [...paymentIds];
  const worker = async () => {
    while (queue.length) await tryRefund(queue.shift());
  };
  Promise.all(Array.from({ length: Math.min(REFUND_CONCURRENCY, queue.length) }, worker)).then(() =>
    console.log(`[admin] sent ${paymentIds.length} refund(s) for a cancelled show`),
  );
}

module.exports = { listShows, getShow, createShow, editShow, cancelShow, LIMITS };
