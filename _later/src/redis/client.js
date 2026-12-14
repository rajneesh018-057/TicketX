const { Redis } = require('ioredis');
const config = require('../config');

function createClient(name) {
  const client = new Redis(config.redisUrl, { maxRetriesPerRequest: 3 });
  client.on('error', (err) => console.error(`[redis:${name}]`, err.message));
  return client;
}

// Main client for commands. The pub/sub pair is created lazily because only
// the Socket.IO adapter needs it (scripts like the seeder should not open it).
const redis = createClient('main');

let pubSub = null;
function getPubSubClients() {
  if (!pubSub) {
    pubSub = { pubClient: createClient('pub'), subClient: createClient('sub') };
  }
  return pubSub;
}

async function closeRedis() {
  const clients = [redis];
  if (pubSub) clients.push(pubSub.pubClient, pubSub.subClient);
  await Promise.allSettled(clients.map((c) => c.quit()));
}

module.exports = { redis, getPubSubClients, closeRedis };
