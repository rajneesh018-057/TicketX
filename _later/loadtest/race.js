/**
 * Concurrency proof: N different users try to hold the SAME seat at the same
 * instant. Exactly one must win; everyone else must get 409.
 *
 *   npm run race                              (500 users, show 1, first available seat)
 *   npm run race -- --users 2000 --show 1 --seat A5 --url http://localhost:4000
 */
const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => {
    if (arg.startsWith('--')) pairs.push([arg.slice(2), all[i + 1]]);
    return pairs;
  }, [])
);

const BASE = args.url || 'http://localhost:4000';
const USERS = Number(args.users || 500);
const SHOW = Number(args.show || 1);

async function main() {
  const map = await fetch(`${BASE}/api/shows/${SHOW}/seats`).then((r) => r.json());
  if (!map.seats) throw new Error(`Could not load seat map: ${JSON.stringify(map)}`);

  const seat = args.seat
    ? map.seats.find((s) => s.label === args.seat)
    : map.seats.find((s) => s.status === 'AVAILABLE');
  if (!seat) throw new Error('No matching seat found');
  if (seat.status !== 'AVAILABLE') console.warn(`! Seat ${seat.label} is ${seat.status}; expect 0 winners.`);

  console.log(`Racing ${USERS} users for seat ${seat.label} (id ${seat.id}) on show ${SHOW}...`);

  const started = performance.now();
  const results = await Promise.all(
    Array.from({ length: USERS }, async (_, i) => {
      const t0 = performance.now();
      try {
        const res = await fetch(`${BASE}/api/shows/${SHOW}/holds`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-user-id': `racer-${i}` },
          body: JSON.stringify({ seatIds: [seat.id] }),
        });
        const body = await res.json();
        return { status: res.status, ms: performance.now() - t0, body };
      } catch (err) {
        return { status: 'NETWORK_ERROR', ms: performance.now() - t0, error: err.message };
      }
    })
  );
  const elapsed = performance.now() - started;

  const byStatus = {};
  for (const r of results) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))].toFixed(0);
  const winners = results.filter((r) => r.status === 201);

  console.log('\nResponses by status:', byStatus);
  console.log(`Total time: ${elapsed.toFixed(0)} ms   p50: ${pct(50)} ms   p95: ${pct(95)} ms   p99: ${pct(99)} ms`);
  if (winners.length === 1) {
    console.log(`\nPASS: exactly one winner (${winners[0].body.booking.userId}, booking ${winners[0].body.booking.id})`);
  } else {
    console.log(`\nFAIL: expected exactly 1 winner, got ${winners.length}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
