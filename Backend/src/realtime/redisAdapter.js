/**
 * Shares live updates between backend processes through Redis pub/sub
 * (phase 4), using @socket.io/redis-adapter.
 *
 * With several backends behind a load balancer, a browser on server B must
 * still hear about a hold made on server A. Each broadcast is delivered to
 * this server's own sockets directly and published to Redis, and every other
 * server delivers it to its own sockets.
 *
 * Like the seat locks, this fails open. While Redis is down, each server still
 * updates its own browsers, but not other servers' browsers. When Redis is back,
 * this server tells its browsers to reload the seat map ("seats:resync"),
 * because they may have missed changes made on other servers in the meantime.
 */
const { createAdapter } = require('@socket.io/redis-adapter');
const config = require('../config');
const { redis } = require('../redis/client');

/**
 * Publishing goes over the main Redis connection, on purpose: it is the one
 * that also unlocks seats. Redis runs one connection's commands in order, so a
 * "released" message is published before the seat's lock is gone, and so before
 * anyone (on any server) can hold the seat and publish "held".
 *
 * The adapter doesn't handle a failed publish, and in Node an unhandled
 * rejection stops the process: catch it here.
 */
function publishClient() {
  let failing = false;
  return {
    publish(channel, message) {
      return redis.publish(channel, message).then(
        (n) => {
          if (failing) console.log('[realtime] publishing to other servers again');
          failing = false;
          return n;
        },
        (err) => {
          if (!failing) console.log(`[realtime] cannot reach other servers (${err.message}); updating local browsers only`);
          failing = true;
          return 0;
        },
      );
    },
    // The adapter adds a warning listener for 'error'; the main client already logs its errors.
    on() {},
    off() {},
  };
}

/**
 * A subscribed connection can't run other commands, so it needs its own.
 * Unlike the main client, it waits for Redis instead of failing: its subscribe
 * commands queue until Redis is reachable, and ioredis subscribes again by
 * itself after every reconnect.
 */
function subscribeClient() {
  const sub = redis.duplicate({
    lazyConnect: false,
    enableOfflineQueue: true,
    maxRetriesPerRequest: null,
    commandTimeout: undefined,
  });
  sub.on('error', () => {}); // state changes are already logged by the main client
  // The adapter ignores what these return. Queued ones are rejected when the
  // connection is closed (at shutdown, maybe with Redis down): don't let that
  // become an unhandled rejection.
  for (const name of ['subscribe', 'psubscribe', 'unsubscribe', 'punsubscribe']) {
    const command = sub[name].bind(sub);
    sub[name] = (...args) => command(...args).catch(() => {});
  }
  return sub;
}

/** Closes the subscriber without waiting for a Redis that is down. */
async function closeSubscriber(sub) {
  if (sub.status !== 'ready') return sub.disconnect();
  const timer = setTimeout(() => sub.disconnect(), 1_000);
  await sub.quit().catch(() => sub.disconnect());
  clearTimeout(timer);
}

/**
 * Installs the Redis adapter on the Socket.IO server.
 * Returns a function that closes the subscriber connection.
 */
function useRedisAdapter(io) {
  const sub = subscribeClient();
  io.adapter(createAdapter(publishClient(), sub, { key: config.realtimeChannel }));

  // Each time we (re)subscribe, browsers already connected here may have missed
  // other servers' changes: after an outage, or if this server started before
  // Redis did. At a normal startup nobody is connected yet, so nobody is asked.
  sub.on('ready', () => {
    if (io.engine.clientsCount === 0) return;
    console.log('[realtime] listening to other servers again: asking browsers to reload seat maps');
    io.local.emit('seats:resync');
  });

  return () => closeSubscriber(sub);
}

module.exports = { useRedisAdapter };
