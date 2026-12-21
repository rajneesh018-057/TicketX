/**
 * Simulated payment gateway (phase 5).
 *
 * Stands in for a real provider such as Razorpay or Stripe, so payments can be
 * built and tested without real money. The rest of the app must treat it as an
 * outside service: a call can be slow, fail, or succeed without the reply ever
 * arriving. The simulator keeps its own ledger in sim_gateway_charges.
 *
 * Card details never reach our backend. In a real integration the browser
 * gives the card to the provider and gets a token back; here the token itself
 * picks the outcome, like a provider's test cards:
 *
 *   tok_success            charged
 *   tok_slow               charged, after config.payments.slowMs
 *   tok_declined           declined by the bank           (nothing charged)
 *   tok_insufficient_funds declined: not enough money     (nothing charged)
 *   tok_unavailable        gateway down, try again later  (nothing charged)
 *   tok_lost_reply         charged, but the reply is lost (outcome unknown to the caller)
 *
 * Like real providers it honours idempotency keys: charging again with a key it
 * has seen returns the first charge instead of making a second one. That is what
 * makes it safe to retry after a lost reply.
 */
const crypto = require('crypto');
const { prisma, isUniqueViolation } = require('../db/prisma');
const config = require('../config');

/**
 * kind says what the caller can conclude:
 *   declined    - not charged; retrying the same payment won't help
 *   unavailable - not charged; retrying later may work
 *   unknown     - may or may not have charged: look it up (findCharge) or retry with the same key
 */
class GatewayError extends Error {
  constructor(kind, code, message) {
    super(message);
    this.name = 'GatewayError';
    this.kind = kind;
    this.code = code;
  }
}

const TEST_TOKENS = new Set(['tok_success', 'tok_slow', 'tok_declined', 'tok_insufficient_funds', 'tok_unavailable', 'tok_lost_reply']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const newId = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('base64url')}`;
// A network round trip to the provider.
const roundTrip = () => sleep(config.payments.gatewayLatencyMs);

const chargeView = (row) => ({
  chargeId: row.id,
  amountMinor: row.amountMinor,
  currency: row.currency,
  refundId: row.refundId,
  createdAt: row.createdAt,
});

function checkChargeInput({ amountMinor, currency, token, idempotencyKey }) {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new TypeError('amountMinor must be a positive integer');
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new TypeError('currency must be a 3-letter code');
  if (typeof token !== 'string') throw new TypeError('token must be a string');
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 255) {
    throw new TypeError('idempotencyKey must be 8-255 characters');
  }
}

/** A key seen before: its charge, or a refusal if it was used for a different amount. */
function replay(existing, { amountMinor, currency }) {
  if (existing.amountMinor !== amountMinor || existing.currency !== currency) {
    throw new GatewayError('declined', 'idempotency_key_reused', 'This idempotency key was used for a different payment');
  }
  return chargeView(existing);
}

/**
 * Charges `amountMinor` (in minor units) to the card behind `token`.
 * Resolves with { chargeId, amountMinor, currency, refundId, createdAt }.
 * Rejects with GatewayError (see its kinds).
 */
async function charge({ amountMinor, currency, token, idempotencyKey }) {
  checkChargeInput({ amountMinor, currency, token, idempotencyKey });
  await roundTrip();

  const existing = await prisma.simGatewayCharge.findUnique({ where: { idempotencyKey } });
  if (existing) return replay(existing, { amountMinor, currency });

  if (!TEST_TOKENS.has(token)) throw new GatewayError('declined', 'invalid_token', 'The payment method is not valid');
  if (token === 'tok_declined') throw new GatewayError('declined', 'card_declined', 'The card was declined');
  if (token === 'tok_insufficient_funds') {
    throw new GatewayError('declined', 'insufficient_funds', 'The card has insufficient funds');
  }
  if (token === 'tok_unavailable') {
    throw new GatewayError('unavailable', 'gateway_unavailable', 'The payment gateway is unavailable. Try again shortly.');
  }
  if (token === 'tok_slow') await sleep(config.payments.slowMs);

  let row;
  try {
    row = await prisma.simGatewayCharge.create({ data: { id: newId('ch'), idempotencyKey, amountMinor, currency } });
  } catch (err) {
    // The same key, charged at the same moment by another request: one charge, shared.
    if (!isUniqueViolation(err)) throw err;
    return replay(await prisma.simGatewayCharge.findUnique({ where: { idempotencyKey } }), { amountMinor, currency });
  }

  if (token === 'tok_lost_reply') {
    throw new GatewayError('unknown', 'timeout', 'No reply from the payment gateway');
  }
  return chargeView(row);
}

/** The charge made with this idempotency key, or null if none was made. For checking after an unknown outcome. */
async function findCharge(idempotencyKey) {
  await roundTrip();
  const row = await prisma.simGatewayCharge.findUnique({ where: { idempotencyKey } });
  return row && chargeView(row);
}

/**
 * Refunds a charge in full. Refunding an already refunded charge returns the
 * same refund, so it is safe to retry. Resolves with { chargeId, refundId }.
 */
async function refund({ chargeId }) {
  if (typeof chargeId !== 'string') throw new TypeError('chargeId must be a string');
  await roundTrip();

  const refundId = newId('re');
  // Only one refund can win, even if two arrive at once.
  const { count } = await prisma.simGatewayCharge.updateMany({
    where: { id: chargeId, refundId: null },
    data: { refundId, refundedAt: new Date() },
  });
  const row = await prisma.simGatewayCharge.findUnique({ where: { id: chargeId } });
  if (!row) throw new GatewayError('declined', 'no_such_charge', 'No such charge');
  return { chargeId, refundId: count === 1 ? refundId : row.refundId };
}

module.exports = { charge, findCharge, refund, GatewayError, TEST_TOKENS };
