const express = require('express');
const config = require('../config');
const { AppError } = require('../utils/errors');
const { isValidWebhookSignature, handleRazorpayEvent } = require('../payments/webhook');
const { RazorpayError } = require('../payments/razorpay');

const router = express.Router();

// POST /api/webhooks/razorpay   (from Razorpay, signed with RAZORPAY_WEBHOOK_SECRET; see payments/webhook.js)
// The raw body is kept: the signature is over the exact bytes Razorpay sent.
router.post('/razorpay', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  if (!config.payments.razorpay.webhookSecret) {
    throw new AppError(503, 'WEBHOOK_NOT_CONFIGURED', 'Set RAZORPAY_WEBHOOK_SECRET to receive Razorpay webhooks');
  }
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const signature = req.get('x-razorpay-signature');
  if (!isValidWebhookSignature(raw, signature)) {
    // Logged, so a secret that differs between Razorpay and RAZORPAY_WEBHOOK_SECRET
    // shows up in the logs. Never the secret or the expected signature.
    console.warn(
      `[webhook] refused: invalid signature (event id ${req.get('x-razorpay-event-id') ?? 'none'}, ` +
        `signature ${signature ? 'present' : 'missing'}, ${raw.length} bytes). ` +
        'If this is Razorpay, the secret in its dashboard differs from RAZORPAY_WEBHOOK_SECRET.',
    );
    throw new AppError(400, 'INVALID_SIGNATURE', 'The webhook signature is not valid');
  }
  let event;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new AppError(400, 'BAD_REQUEST', 'The webhook body is not JSON');
  }

  let outcome;
  try {
    outcome = await handleRazorpayEvent(event);
  } catch (err) {
    if (!(err instanceof RazorpayError)) throw err;
    // Razorpay's API couldn't be asked. A 5xx makes Razorpay send the webhook
    // again later; the reconcile loop would also settle the payment meanwhile.
    console.error(`[webhook] ${event.event}: could not check with Razorpay, it will resend: ${err.message}`);
    throw new AppError(503, 'PAYMENT_PROVIDER_ERROR', 'Razorpay could not be reached. Send again later.');
  }
  if (outcome !== 'ignored') console.log(`[webhook] ${event.event} (${req.get('x-razorpay-event-id') ?? 'no id'}): ${outcome}`);
  res.json({ ok: true, outcome });
});

module.exports = router;
