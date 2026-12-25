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
const { prisma } = require('../src/db/prisma');
const { intOpt, sleep, label, createKit, stateOf, checkMoney, checkSeats } = require('./raceKit');

const ROUNDS = intOpt('rounds', 10, 1, 200);
const CLICKS = intOpt('clicks', 5, 2, 50);
// In C and E the release waits a random 0..JITTER ms, so it lands before, during
// and after the payment (a charge takes about GATEWAY_LATENCY_MS * 2 on the server).
const JITTER = intOpt('jitter', 700, 0, 10000, ' (ms)');

// Throwaway users are recognisable by this email domain.
const kit = createKit({ domain: '@payrace.ticketx.local', prefix: 'pay' });
const { hold, start, charge, cancel, freeSeat, holdAndStart } = kit;
const cancelSoon = async (token, bookingId) => {
  await sleep(Math.random() * JITTER);
  return cancel(token, bookingId);
};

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

kit.main(() =>
  kit.run({ scenarios, rounds: ROUNDS, pass: 'no money lost or taken twice, no seat sold twice.' }),
);
