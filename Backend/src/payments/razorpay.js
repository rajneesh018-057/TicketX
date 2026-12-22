/**
 * Razorpay (phase 5): the few REST calls Standard Web Checkout needs.
 * https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/
 *
 * The flow:
 *   1. createOrder: our backend creates an order for the booking's amount.
 *   2. The browser opens Razorpay Checkout with the order id. The customer pays
 *      there: card details go to Razorpay, never to us.
 *   3. Checkout hands the browser { razorpay_payment_id, razorpay_order_id,
 *      razorpay_signature }, which it sends to our backend.
 *   4. isValidSignature checks they came from Razorpay, and fetchPayment asks
 *      Razorpay directly what happened, before the booking is confirmed.
 *
 * Errors are thrown as RazorpayError. `kind` is 'unavailable' when Razorpay
 * couldn't be reached or answered with a server error (worth retrying), and
 * 'rejected' when it refused the request.
 */
const crypto = require('crypto');
const config = require('../config');

const API = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 10_000;

class RazorpayError extends Error {
  constructor(kind, status, code, message) {
    super(message);
    this.name = 'RazorpayError';
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

function credentials() {
  const { keyId, keySecret } = config.payments.razorpay;
  if (!keyId || !keySecret) throw new Error('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be set to use Razorpay');
  return { keyId, keySecret };
}

async function call(method, path, body) {
  const { keyId, keySecret } = credentials();
  let response;
  try {
    response = await fetch(API + path, {
      method,
      headers: {
        authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'),
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new RazorpayError('unavailable', 0, 'NETWORK', `Razorpay could not be reached (${err.name})`);
  }
  const data = await response.json().catch(() => null);
  if (response.ok && data) return data;
  const kind = response.status >= 500 || response.status === 429 ? 'unavailable' : 'rejected';
  // Razorpay's error descriptions are about the request, never about our keys' values.
  throw new RazorpayError(kind, response.status, data?.error?.code ?? 'UNKNOWN', data?.error?.description ?? `Razorpay answered ${response.status}`);
}

/** Creates an order for `amountMinor` (paise). `receipt` is our own reference, max 40 characters. */
const createOrder = ({ amountMinor, currency, receipt, notes }) =>
  call('POST', '/orders', { amount: amountMinor, currency, receipt, notes });

const fetchOrder = (orderId) => call('GET', `/orders/${encodeURIComponent(orderId)}`);
const fetchPayment = (paymentId) => call('GET', `/payments/${encodeURIComponent(paymentId)}`);
/** All payment attempts made on an order (the customer may have retried inside Checkout). */
const fetchOrderPayments = async (orderId) => (await call('GET', `/orders/${encodeURIComponent(orderId)}/payments`)).items;

/** Captures an authorized payment (when the account doesn't capture automatically). */
const capturePayment = (paymentId, amountMinor, currency) =>
  call('POST', `/payments/${encodeURIComponent(paymentId)}/capture`, { amount: amountMinor, currency });

/** Refunds a captured payment in full. */
const refundPayment = (paymentId, notes) => call('POST', `/payments/${encodeURIComponent(paymentId)}/refund`, { notes });

/** The refunds already made on a payment. */
const fetchPaymentRefunds = async (paymentId) => (await call('GET', `/payments/${encodeURIComponent(paymentId)}/refunds`)).items;

/**
 * Checkout's signature: HMAC-SHA256 of "<order id>|<payment id>" with the key
 * secret. A valid one proves Razorpay issued this payment id for this order.
 */
function isValidSignature({ orderId, paymentId, signature }) {
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = crypto.createHmac('sha256', credentials().keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

module.exports = {
  createOrder,
  fetchOrder,
  fetchPayment,
  fetchOrderPayments,
  capturePayment,
  refundPayment,
  fetchPaymentRefunds,
  isValidSignature,
  RazorpayError,
  keyId: () => credentials().keyId,
};
