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

module.exports = {
  env,
  port: num(process.env.PORT, 4000),
  // Comma-separated list of allowed frontend origins.
  corsOrigins: (process.env.CORS_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  currency: process.env.CURRENCY || 'INR',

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
  },

  auth: {
    accessTokenSecret: process.env.JWT_ACCESS_SECRET,
    accessTokenTtl: process.env.ACCESS_TOKEN_TTL || '15m',
    refreshTokenTtlDays: num(process.env.REFRESH_TOKEN_TTL_DAYS, 7),
    cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : env === 'production',
  },
};
