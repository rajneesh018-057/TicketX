require('dotenv').config({ quiet: true });

const num = (value, fallback) => {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
};

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill in your Supabase connection strings.');
}

module.exports = {
  env: process.env.NODE_ENV || 'development',
  port: num(process.env.PORT, 4000),
  corsOrigin: process.env.CORS_ORIGIN || '*',

  // Runtime connection. On Supabase use the transaction pooler (port 6543).
  databaseUrl: process.env.DATABASE_URL,
  // 'require' (default when the URL points at Supabase) or 'disable'.
  databaseSsl: process.env.DATABASE_SSL || (/supabase\.(co|com)/.test(process.env.DATABASE_URL) ? 'require' : 'disable'),
  // Optional path to Supabase's root CA (Dashboard > Database > SSL) to verify the server certificate.
  databaseCaCert: process.env.DATABASE_CA_CERT || '',
  databasePoolSize: num(process.env.DATABASE_POOL_SIZE, 10),

  redisUrl: process.env.REDIS_URL || 'redis://localhost:6381',

  // How long a seat stays reserved for a user before it is released.
  holdTtlMs: num(process.env.HOLD_TTL_MS, 5 * 60 * 1000),
  maxSeatsPerBooking: num(process.env.MAX_SEATS_PER_BOOKING, 10),

  // Payment simulator: probability (0..1) that a charge is declined.
  paymentFailureRate: num(process.env.PAYMENT_FAILURE_RATE, 0.1),
  currency: process.env.CURRENCY || 'INR',

  // Background expiry sweeper interval.
  expirySweepMs: num(process.env.EXPIRY_SWEEP_MS, 5000),

  // Idempotency keys older than this are deleted; in-progress keys older than
  // the stale window are assumed to belong to a crashed request.
  idempotencyRetentionHours: num(process.env.IDEMPOTENCY_RETENTION_HOURS, 24),
  idempotencyStaleSeconds: num(process.env.IDEMPOTENCY_STALE_SECONDS, 60),
};
