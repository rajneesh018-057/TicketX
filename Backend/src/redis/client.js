/**
 * Redis connection.
 *
 * Redis is a speed-up, not the source of truth: the database's unique index
 * still prevents double booking on its own. So the app keeps running if Redis
 * is down. Commands fail immediately instead of queueing, callers fall back
 * to the database, and ioredis keeps reconnecting in the background.
 */
const { Redis } = require('ioredis');
const config = require('../config');

const redis = new Redis(config.redisUrl, {
  lazyConnect: true, // connect explicitly in server.js, so scripts that import this don't open a connection
  enableOfflineQueue: false, // while disconnected, fail commands right away instead of letting requests hang
  maxRetriesPerRequest: 1,
  connectTimeout: 2_000,
  // A connected but stuck Redis must not hold up bookings: give up and use the database.
  commandTimeout: 1_000,
  // Reconnect forever, backing off up to 2 s between attempts.
  retryStrategy: (attempt) => Math.min(attempt * 200, 2_000),
});

// Log state changes once, not every failed reconnect attempt.
let lastState = null;
function logState(state, detail = '') {
  if (state === lastState) return;
  lastState = state;
  const msg = { up: 'connected', down: 'unavailable, using the database only until it is back' }[state];
  console.log(`[redis] ${msg}${detail ? ` (${detail})` : ''}`);
}
redis.on('ready', () => logState('up'));
redis.on('error', (err) => logState('down', err.code || err.message));
redis.on('end', () => logState('down', 'connection closed'));

/** True if Redis is connected and can take commands right now. */
const isRedisReady = () => redis.status === 'ready';

/** Try to connect once at startup. Never throws: the app works without Redis. */
async function connectRedis() {
  try {
    await redis.connect();
    await redis.ping();
  } catch (err) {
    logState('down', err.code || err.message);
  }
}

/** PING with a short timeout, for /health. */
async function pingRedis(timeoutMs = 500) {
  if (!isRedisReady()) return false;
  try {
    const reply = await Promise.race([
      redis.ping(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
    ]);
    return reply === 'PONG';
  } catch {
    return false;
  }
}

async function closeRedis() {
  if (redis.status === 'end' || redis.status === 'wait') return;
  await redis.quit().catch(() => redis.disconnect());
}

module.exports = { redis, isRedisReady, connectRedis, pingRedis, closeRedis };
