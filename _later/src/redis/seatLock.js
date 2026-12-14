/**
 * Temporary seat locks in Redis.
 *
 * Each seat gets a key   seat:lock:{<showId>}:<seatId>  ->  <bookingId>
 * with a TTL. The {showId} hash tag keeps all seats of a show in the same
 * Redis Cluster slot, so the multi-key Lua scripts below stay valid if this
 * moves to a cluster.
 *
 * Locking several seats is all-or-nothing and atomic: the Lua script runs
 * without interruption, so two users can never both win the same seat.
 */
const { redis } = require('./client');

const seatKey = (showId, seatId) => `seat:lock:{${showId}}:${seatId}`;

// Returns 0 on success, or the 1-based index of the first seat already held
// by a different owner.
redis.defineCommand('acquireSeatLocks', {
  lua: `
    for i, key in ipairs(KEYS) do
      local owner = redis.call('GET', key)
      if owner and owner ~= ARGV[1] then
        return i
      end
    end
    for _, key in ipairs(KEYS) do
      redis.call('SET', key, ARGV[1], 'PX', ARGV[2])
    end
    return 0
  `,
});

// Deletes only the keys still owned by ARGV[1], so a slow request cannot
// release a lock that has since expired and been taken by someone else.
redis.defineCommand('releaseSeatLocks', {
  lua: `
    local released = 0
    for _, key in ipairs(KEYS) do
      if redis.call('GET', key) == ARGV[1] then
        redis.call('DEL', key)
        released = released + 1
      end
    end
    return released
  `,
});

/** @returns {Promise<number|null>} null on success, otherwise the conflicting seatId */
async function acquire(showId, seatIds, owner, ttlMs) {
  const keys = seatIds.map((id) => seatKey(showId, id));
  const conflictIndex = await redis.acquireSeatLocks(keys.length, ...keys, owner, ttlMs);
  return conflictIndex === 0 ? null : seatIds[conflictIndex - 1];
}

async function release(showId, seatIds, owner) {
  if (!seatIds.length) return 0;
  const keys = seatIds.map((id) => seatKey(showId, id));
  return redis.releaseSeatLocks(keys.length, ...keys, owner);
}

/** @returns {Promise<Set<number>>} the subset of seatIds currently locked */
async function lockedSeatIds(showId, seatIds) {
  if (!seatIds.length) return new Set();
  const owners = await redis.mget(seatIds.map((id) => seatKey(showId, id)));
  return new Set(seatIds.filter((_, i) => owners[i] !== null));
}

async function flushAll() {
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', 'seat:lock:*', 'COUNT', 500);
    if (keys.length) await redis.del(...keys);
    cursor = next;
  } while (cursor !== '0');
}

module.exports = { acquire, release, lockedSeatIds, flushAll, seatKey };
