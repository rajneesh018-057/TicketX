/**
 * Seat locks in Redis: a fast first filter in front of the database.
 *
 * When many people want the same seat, the first request locks it in Redis and
 * everyone after it is turned away in about a millisecond, without a database
 * query. The database's unique index stays the guarantee against double
 * booking: if Redis is down, slow or was emptied, callers carry on to the
 * database (they "fail open"), which is still correct, only slower.
 *
 * One key per seat:  seatlock:{show:<showId>}:<seatId>  ->  "<userId>:<random token>"
 * It expires together with the hold. The {show:...} part keeps a show's keys in
 * one hash slot, so the multi-key scripts below also work on Redis Cluster.
 */
const crypto = require('crypto');
const { redis, isRedisReady } = require('./client');

// Lock every key or none: return the positions (1-based) of keys already taken.
redis.defineCommand('seatLockAll', {
  lua: `
    local taken = {}
    for i, key in ipairs(KEYS) do
      if redis.call('EXISTS', key) == 1 then taken[#taken + 1] = i end
    end
    if #taken == 0 then
      for _, key in ipairs(KEYS) do redis.call('SET', key, ARGV[1], 'PX', ARGV[2]) end
    end
    return taken`,
});

// Delete the keys whose value starts with ARGV[1]: someone else's lock is left alone.
redis.defineCommand('seatUnlockOwned', {
  lua: `
    local removed = 0
    for _, key in ipairs(KEYS) do
      local owner = redis.call('GET', key)
      if owner and string.sub(owner, 1, #ARGV[1]) == ARGV[1] then
        redis.call('DEL', key)
        removed = removed + 1
      end
    end
    return removed`,
});

const seatKey = (showId, seatId) => `seatlock:{show:${showId}}:${seatId}`;

function warn(action, err) {
  console.warn(`[redis] seat ${action} skipped, the database decides alone: ${err.message}`);
}

/**
 * Try to lock seats for a user.
 * @returns {Promise<{ token: string | null, takenSeatIds: number[] }>}
 *   token: pass it to unlockSeats if the hold then fails; null when Redis was
 *   not used. takenSeatIds: seats someone else has locked (nothing was locked).
 */
async function lockSeats({ showId, seatIds, userId, ttlMs }) {
  if (!isRedisReady()) return { token: null, takenSeatIds: [] };
  const token = `${userId}:${crypto.randomUUID()}`;
  try {
    const taken = await redis.seatLockAll(
      seatIds.length,
      ...seatIds.map((id) => seatKey(showId, id)),
      token,
      ttlMs,
    );
    if (taken.length) return { token: null, takenSeatIds: taken.map((i) => seatIds[i - 1]) };
    return { token, takenSeatIds: [] };
  } catch (err) {
    warn('lock', err);
    return { token: null, takenSeatIds: [] };
  }
}

/**
 * Release seats locked by `owner`: a token from lockSeats (one attempt), or a
 * user id (all of that user's locks on these seats). Never throws: a lock left
 * behind only expires later.
 */
async function unlockSeats({ showId, seatIds, owner }) {
  if (!owner || !seatIds.length || !isRedisReady()) return 0;
  const prefix = owner.includes(':') ? owner : `${owner}:`;
  try {
    return await redis.seatUnlockOwned(seatIds.length, ...seatIds.map((id) => seatKey(showId, id)), prefix);
  } catch (err) {
    warn('unlock', err);
    return 0;
  }
}

module.exports = { lockSeats, unlockSeats, seatKey };
