/**
 * Expiry race test: holds running out while money arrives, the customer
 * releases or retries, other users grab the seat, and several servers sweep
 * and reconcile at the same moment. Each scenario runs for several rounds,
 * then checks that no money was lost or kept for a booking that isn't
 * CONFIRMED, and no seat ended up in two bookings.
 *
 *   npm run race:expiry                          10 rounds of each scenario, show 1
 *   npm run race:expiry -- --rounds 30 --jitter 300
 *   npm run race:expiry -- --url http://localhost:4000 --show 2
 *
 * The server must be running with PAYMENT_GATEWAY=simulated (no real money),
 * from the same .env as this script. Holds are made to run out by moving their
 * expires_at into the past, so the test doesn't wait minutes.
 *
 * This script plays extra servers: it runs the expiry sweep (expireHolds) and
 * the payment reconciler in-process, alongside the server's own loops, while
 * customers' requests go to the server. Its own sweeps announce nothing over
 * WebSockets (there are no sockets here); the server's do.
 *
 * Scenarios
 *   F  money in as the hold runs out   paid with a lost reply, the hold runs out past its grace;
 *                                      then the customer retries, a sweep and a reconcile at once
 *   G  run out, release and grab       a hold that ran out is swept and released at once,
 *                                      while another user tries to hold the seat
 *   H  several servers                 six holds in mixed states; 3 sweeps, 2 reconcilers
 *                                      and the customers' retries all at once
 *   I  grace saves a last-second payment  paid with a lost reply, the hold ran out a second ago;
 *                                      3 sweeps at once, then the reconciler. Must be CONFIRMED.
 *   J  late click on Pay               an unpaid hold ran out past its grace; sweeps and a reconcile
 *                                      while the customer clicks Pay. Must never be charged.
 */
const config = require('../src/config');
const { prisma } = require('../src/db/prisma');
const { expireHolds } = require('../src/services/expiryService');
const { reconcilePayment } = require('../src/services/paymentService');
const { reconcileOpenPayments } = require('../src/payments/reconcile');
const { intOpt, sleep, label, createKit, stateOf, checkMoney, checkSeats } = require('./raceKit');

const ROUNDS = intOpt('rounds', 10, 1, 200);
// Each racer starts after a random 0..JITTER ms, so every order happens over the rounds.
const JITTER = intOpt('jitter', 500, 0, 10000, ' (ms)');
const GRACE = config.booking.paymentGraceMs;

const kit = createKit({ domain: '@expiryrace.ticketx.local', prefix: 'exp' });
const { hold, start, charge, cancel, holdAndStart } = kit;

const soon = async (fn) => {
  await sleep(Math.random() * JITTER);
  return fn();
};
/** Makes a hold run out `msAgo` ms ago, as if the clock had moved on. */
const ranOut = (bookingId, msAgo) =>
  prisma.booking.update({ where: { id: bookingId }, data: { expiresAt: new Date(Date.now() - msAgo) } });
/** The sweep, as another server runs it: never throws, like the loop. */
const sweep = () => expireHolds().catch((err) => ({ error: err.message }));
const reconcile = (paymentId) => reconcilePayment(paymentId).catch((err) => `error: ${err.message}`);
const reconcileAll = () => reconcileOpenPayments({ olderThanMs: 0 }).catch((err) => ({ error: err.message }));

/** Holds a seat, starts paying, and charges with a reply that gets lost: the money is in, unknown to us. */
async function paidLostReply(user) {
  const x = await holdAndStart(user);
  const c = await charge(user.token, x.bookingId, x.paymentId, 'tok_lost_reply');
  if (label(c) !== '502 PAYMENT_OUTCOME_UNKNOWN') throw new Error(`lost-reply charge answered ${label(c)}`);
  return x;
}

const expect = (problems, state, allowed) => {
  if (!allowed.includes(state.booking.status)) problems.push(`booking ${state.booking.status}, expected ${allowed.join(' or ')}`);
};
const errorsIn = (results) => results.flatMap((r) => (r?.error ? [r.error] : typeof r === 'string' && r.startsWith('error') ? [r] : []));

// ---------------------------------------------------------------------------
// Scenarios: each round returns { outcome, problems }
// ---------------------------------------------------------------------------
const scenarios = [
  {
    id: 'F',
    name: 'money in as the hold runs out: retry, sweep and reconcile at once',
    users: 1,
    async round([u]) {
      const x = await paidLostReply(u);
      await ranOut(x.bookingId, GRACE + 1000);
      const [retry, ...others] = await Promise.all([
        soon(() => charge(u.token, x.bookingId, x.paymentId)),
        soon(sweep),
        soon(() => reconcile(x.paymentId)),
      ]);
      const state = await stateOf(x.bookingId);
      const problems = [...checkMoney(state), ...checkSeats(state), ...errorsIn(others)];
      expect(problems, state, ['CONFIRMED', 'EXPIRED']);
      const want = state.booking.status === 'CONFIRMED' ? '200' : '409 BOOKING_RELEASED_REFUNDED';
      if (label(retry) !== want) problems.push(`retry answered ${label(retry)}, expected ${want}`);
      const outcome = state.booking.status === 'CONFIRMED' ? 'money settled first: confirmed' : 'ran out first: money refunded';
      return { outcome, problems };
    },
  },
  {
    id: 'G',
    name: 'a hold that ran out is swept and released at once, while another user grabs the seat',
    users: 2,
    async round([u, other]) {
      const seat = await kit.freeSeat();
      const h = await hold(u.token, seat.id);
      if (h.status !== 201) throw new Error(`hold failed: ${label(h)}`);
      const bookingId = h.body.booking.id;
      await ranOut(bookingId, 1000);
      const [released, swept, grab] = await Promise.all([
        soon(() => cancel(u.token, bookingId)),
        soon(sweep),
        (async () => {
          // An eager customer refreshing the seat map until the seat frees up.
          for (let i = 0; i < 40; i++) {
            const g = await hold(other.token, seat.id);
            if (g.status !== 409) return g;
            await sleep(25);
          }
          return { status: 409 };
        })(),
      ]);
      const mine = await stateOf(bookingId);
      const problems = [...checkMoney(mine), ...checkSeats(mine), ...errorsIn([swept])];
      expect(problems, mine, ['EXPIRED', 'CANCELLED']);
      if (released.status !== 200) problems.push(`release answered ${label(released)}`);
      let outcome = `${mine.booking.status === 'EXPIRED' ? 'swept' : 'released'} first; seat not grabbed in time`;
      if (grab.status === 201) {
        const y = grab.body.booking.id;
        const s = await start(other.token, y);
        const paid = s.status === 201 ? await charge(other.token, y, s.body.checkout.paymentId) : s;
        const theirs = await stateOf(y);
        problems.push(...checkMoney(theirs), ...checkSeats(theirs));
        if (paid.status !== 200) problems.push(`the other user's payment answered ${label(paid)}`);
        outcome = `${mine.booking.status === 'EXPIRED' ? 'swept' : 'released'} first; the other user got the seat and paid`;
      } else if (grab.status !== 409) problems.push(`the other user's hold answered ${label(grab)}`);
      const active = await prisma.bookingSeat.count({ where: { seatId: seat.id, active: true } });
      if (active > 1) problems.push(`seat ${seat.label} is in ${active} active bookings`);
      return { outcome, problems };
    },
  },
  {
    id: 'H',
    name: 'several servers: 6 holds, 3 sweeps, 2 reconcilers and the customers at once',
    users: 6,
    async round(users) {
      // [what it is, the states it may end in, does the customer retry]
      const kinds = [
        ['unpaid, ran out', ['EXPIRED'], false],
        ['unpaid, ran out', ['EXPIRED'], false],
        ['paid, ran out past grace', ['CONFIRMED', 'EXPIRED'], true],
        ['paid, ran out past grace', ['CONFIRMED', 'EXPIRED'], false],
        ['paid, ran out within grace', ['CONFIRMED'], true],
        ['paid, still held', ['CONFIRMED'], false],
      ];
      const holds = [];
      for (const [i, [kind, allowed, retries]] of kinds.entries()) {
        const u = users[i];
        let x;
        if (kind.startsWith('unpaid')) {
          const seat = await kit.freeSeat();
          const h = await hold(u.token, seat.id);
          if (h.status !== 201) throw new Error(`hold failed: ${label(h)}`);
          x = { seat, bookingId: h.body.booking.id };
        } else {
          x = await paidLostReply(u);
        }
        if (kind.includes('past grace')) await ranOut(x.bookingId, GRACE + 1000);
        else if (kind.includes('ran out')) await ranOut(x.bookingId, 1000);
        holds.push({ ...x, u, kind, allowed, retries });
      }

      const retries = holds.filter((h) => h.retries).map((h) => soon(() => charge(h.u.token, h.bookingId, h.paymentId)));
      const servers = [sweep, sweep, sweep, reconcileAll, reconcileAll].map((fn) => soon(fn));
      const [answers, results] = await Promise.all([Promise.all(retries), Promise.all(servers)]);

      const problems = errorsIn(results);
      const ends = [];
      for (const h of holds) {
        const state = await stateOf(h.bookingId);
        const own = [...checkMoney(state), ...checkSeats(state)];
        expect(own, state, h.allowed);
        problems.push(...own.map((p) => `${h.kind}: ${p}`));
        ends.push(state.booking.status);
      }
      for (const a of answers) {
        if (!['200', '409 BOOKING_RELEASED_REFUNDED'].includes(label(a))) problems.push(`a customer's retry answered ${label(a)}`);
      }
      const confirmed = ends.filter((s) => s === 'CONFIRMED').length;
      return { outcome: `${confirmed} confirmed, ${ends.length - confirmed} expired`, problems };
    },
  },
  {
    id: 'I',
    name: 'grace saves a last-second payment: 3 sweeps at once, then the reconciler',
    users: 1,
    async round([u]) {
      const x = await paidLostReply(u);
      await ranOut(x.bookingId, 1000);
      // The customer closed the tab: only the servers are left.
      const swept = await Promise.all([soon(sweep), soon(sweep), soon(sweep)]);
      const found = await reconcile(x.paymentId);
      const state = await stateOf(x.bookingId);
      const problems = [...checkMoney(state), ...checkSeats(state), ...errorsIn([...swept, found])];
      expect(problems, state, ['CONFIRMED']);
      // 'closed': the server's own reconciler got there first.
      if (found !== 'confirmed' && found !== 'closed') problems.push(`the reconciler answered ${found}, expected confirmed`);
      return { outcome: `${state.booking.status} by the reconciler`, problems };
    },
  },
  {
    id: 'J',
    name: 'late click on Pay: an unpaid hold past its grace, swept and reconciled at once',
    users: 1,
    async round([u]) {
      const x = await holdAndStart(u);
      await ranOut(x.bookingId, GRACE + 1000);
      const [paid, ...others] = await Promise.all([
        soon(() => charge(u.token, x.bookingId, x.paymentId)),
        soon(sweep),
        soon(sweep),
        soon(() => reconcile(x.paymentId)),
      ]);
      const state = await stateOf(x.bookingId);
      const problems = [...checkMoney(state), ...checkSeats(state), ...errorsIn(others)];
      expect(problems, state, ['EXPIRED']);
      if (state.charges.length) problems.push(`${state.charges.length} gateway charge(s) for a hold that had run out`);
      if (label(paid) !== '409 HOLD_EXPIRED') problems.push(`the late payment answered ${label(paid)}, expected 409 HOLD_EXPIRED`);
      return { outcome: 'EXPIRED, nothing charged', problems };
    },
  },
];

kit.main(() =>
  kit.run({
    scenarios,
    rounds: ROUNDS,
    intro: `Payment grace ${GRACE / 1000}s (HOLD_PAYMENT_GRACE_MS), jitter ${JITTER} ms`,
    pass: 'no money lost or kept for a booking that is not CONFIRMED, no seat in two bookings.',
  }),
);
