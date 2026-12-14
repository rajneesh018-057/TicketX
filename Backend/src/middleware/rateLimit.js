/**
 * Brute-force protection for auth endpoints, per client IP.
 * Uses in-memory counters, so the limits apply per server instance. Phase 3
 * can move them to Redis so they are shared across instances.
 */
const { rateLimit } = require('express-rate-limit');

function limiter({ windowMinutes, limit, message, skipSuccessfulRequests = false }) {
  return rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit,
    skipSuccessfulRequests,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next, options) =>
      res.status(options.statusCode).json({ error: { code: 'TOO_MANY_REQUESTS', message } }),
  });
}

// Failed logins only: 10 per 15 minutes.
const loginLimiter = limiter({
  windowMinutes: 15,
  limit: 10,
  skipSuccessfulRequests: true,
  message: 'Too many failed login attempts. Try again in 15 minutes.',
});

const registerLimiter = limiter({
  windowMinutes: 60,
  limit: 20,
  message: 'Too many accounts created from this network. Try again later.',
});

module.exports = { loginLimiter, registerLimiter };
