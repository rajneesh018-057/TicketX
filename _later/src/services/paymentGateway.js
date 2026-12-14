/**
 * Simulated payment provider (stand-in for Razorpay / Stripe).
 *
 * Like real providers, it accepts an idempotency key: repeating a charge with
 * the same key returns the original result instead of charging twice.
 * State is in-memory, which is fine for a simulator. A real provider keeps it
 * on its side.
 */
const { randomUUID } = require('crypto');
const config = require('../config');

const charges = new Map(); // idempotencyKey -> Promise<result>

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const latency = () => sleep(50 + Math.random() * 150);

/**
 * @param {{ amountMinor: number, idempotencyKey: string, simulate?: 'success' | 'fail' }} input
 * @returns {Promise<{ ok: true, ref: string } | { ok: false, reason: string }>}
 */
function charge({ amountMinor, idempotencyKey, simulate }) {
  if (charges.has(idempotencyKey)) return charges.get(idempotencyKey);

  const result = (async () => {
    await latency();
    const declined =
      simulate === 'fail' || (simulate !== 'success' && Math.random() < config.paymentFailureRate);
    if (declined) return { ok: false, reason: 'CARD_DECLINED' };
    return { ok: true, ref: `pay_${randomUUID()}`, amountMinor };
  })();

  charges.set(idempotencyKey, result);
  return result;
}

/** @returns {Promise<{ ok: true, ref: string }>} */
async function refund({ ref }) {
  await latency();
  return { ok: true, ref: `rfnd_${randomUUID()}`, chargeRef: ref };
}

module.exports = { charge, refund };
