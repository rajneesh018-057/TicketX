require('dotenv').config({ quiet: true });

const num = (value, fallback) => {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
};

const env = process.env.NODE_ENV || 'development';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill in your Supabase connection strings.');
}
if (!process.env.JWT_ACCESS_SECRET || process.env.JWT_ACCESS_SECRET.length < 32) {
  throw new Error('JWT_ACCESS_SECRET must be set to a random string of at least 32 characters (see .env.example).');
}

const paymentGateway = process.env.PAYMENT_GATEWAY || (process.env.RAZORPAY_KEY_ID ? 'razorpay' : 'simulated');
if (!['razorpay', 'simulated'].includes(paymentGateway)) {
  throw new Error('PAYMENT_GATEWAY must be "razorpay" or "simulated".');
}
if (paymentGateway === 'razorpay' && !(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)) {
  throw new Error('PAYMENT_GATEWAY is razorpay: set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET, or use PAYMENT_GATEWAY=simulated.');
}

module.exports = {
  env,
  port: num(process.env.PORT, 4000),
  // Comma-separated list of allowed frontend origins.
  corsOrigins: (process.env.CORS_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  currency: process.env.CURRENCY || 'INR',
  // Proxies in front of the API (nginx, a load balancer) that it trusts to
  // report the client's IP in X-Forwarded-For. 0 when it is reached directly.
  // Rate limits count requests per client IP, so behind a proxy this must be set.
  trustProxy: num(process.env.TRUST_PROXY, 0),

  // Runtime connection. On Supabase use the transaction pooler (port 6543).
  databaseUrl: process.env.DATABASE_URL,
  // 'require' (default when the URL points at Supabase) or 'disable'.
  databaseSsl: process.env.DATABASE_SSL || (/supabase\.(co|com)/.test(process.env.DATABASE_URL) ? 'require' : 'disable'),
  // Optional path to Supabase's root CA (Dashboard > Database > SSL) to verify the server certificate.
  databaseCaCert: process.env.DATABASE_CA_CERT || '',
  databasePoolSize: num(process.env.DATABASE_POOL_SIZE, 10),

  // Redis: fast seat locks in front of the database (phase 3).
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6381',
  // Redis pub/sub channel prefix for live updates between backend processes.
  // Pub/sub ignores the database number in REDIS_URL, so two setups sharing
  // one Redis need different names here.
  realtimeChannel: process.env.REALTIME_CHANNEL || 'ticketx',

  booking: {
    // How long held seats stay reserved while the user pays.
    holdTtlMs: num(process.env.HOLD_TTL_MS, 5 * 60 * 1000),
    maxSeatsPerBooking: num(process.env.MAX_SEATS_PER_BOOKING, 10),
    // Paid bookings can be cancelled, with a full refund, until this long before the show.
    cancelCutoffMs: num(process.env.CANCEL_CUTOFF_MS, 2 * 60 * 60 * 1000),
    // Phase 6: how often holds that ran out are looked for and released.
    expirySweepMs: num(process.env.HOLD_SWEEP_MS, 15 * 1000),
    // Extra time a hold that ran out keeps its seats while one of its payments
    // is still open, so money arriving a moment late can still confirm it.
    paymentGraceMs: num(process.env.HOLD_PAYMENT_GRACE_MS, 2 * 60 * 1000),
  },

  // Phase 5: payments.
  payments: {
    // "razorpay" (needs the keys below) or "simulated" (src/payments/gateway.js, no account needed).
    gateway: paymentGateway,
    razorpay: {
      // Dashboard > Account & Settings > API Keys. Use test-mode keys (rzp_test_...) for development.
      keyId: process.env.RAZORPAY_KEY_ID || '',
      keySecret: process.env.RAZORPAY_KEY_SECRET || '',
      // Dashboard > Account & Settings > Webhooks: the secret you set there (see payments/webhook.js).
      webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
    },
    // Simulated gateway: delay of every call, like a network round trip to a real provider.
    gatewayLatencyMs: num(process.env.GATEWAY_LATENCY_MS, 300),
    // Extra delay for the tok_slow test token.
    slowMs: num(process.env.GATEWAY_SLOW_MS, 5000),
    // Phase 6: payments left open (a lost reply, a closed tab) are checked with
    // the gateway this often, once they have been open this long.
    reconcileEveryMs: num(process.env.PAYMENT_RECONCILE_MS, 30 * 1000),
    stuckAfterMs: num(process.env.PAYMENT_STUCK_AFTER_MS, 60 * 1000),
    // An open payment with no money, whose hold is gone, is closed (FAILED,
    // abandoned) once it is this old. Money paid into it later is still refunded.
    abandonAfterMs: num(process.env.PAYMENT_ABANDON_AFTER_MS, 30 * 60 * 1000),
  },

  // Phase 6: how often the server checks (and repairs) the data's consistency.
  consistency: {
    checkEveryMs: num(process.env.CONSISTENCY_CHECK_MS, 5 * 60 * 1000),
  },

  // Show photos: Supabase Storage in the same project as the database.
  // Without these, the app works and shows have no photos; uploads answer 503.
  storage: {
    supabaseUrl: process.env.SUPABASE_URL || '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    bucket: process.env.SHOW_IMAGES_BUCKET || 'show-images',
    maxImageBytes: num(process.env.SHOW_IMAGE_MAX_BYTES, 5 * 1024 * 1024),
  },

  // TMDB (The Movie Database): posters and details for movies. Either a v3
  // API key or a v4 read access token. Without it, movie search answers 503.
  tmdb: {
    apiKey: process.env.TMDB_API_KEY || '',
    apiUrl: process.env.TMDB_API_URL || 'https://api.themoviedb.org/3',
    language: process.env.TMDB_LANGUAGE || 'en-US',
  },

  auth: {
    accessTokenSecret: process.env.JWT_ACCESS_SECRET,
    accessTokenTtl: process.env.ACCESS_TOKEN_TTL || '15m',
    refreshTokenTtlDays: num(process.env.REFRESH_TOKEN_TTL_DAYS, 7),
    cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : env === 'production',
  },
};
