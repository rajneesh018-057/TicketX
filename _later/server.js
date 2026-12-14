const http = require('http');
const config = require('./src/config');
const app = require('./src/app');
const { prisma } = require('./src/db/prisma');
const { redis, closeRedis } = require('./src/redis/client');
const { initRealtime, closeRealtime } = require('./src/realtime');
const { startExpiryWorker } = require('./src/jobs/expiryWorker');

async function main() {
  // Fail fast if a dependency is unreachable.
  await prisma.$queryRaw`SELECT 1`;
  await redis.ping();

  const server = http.createServer(app);
  initRealtime(server);
  const stopExpiryWorker = startExpiryWorker();

  server.listen(config.port, () => {
    console.log(`[ticketx] listening on http://localhost:${config.port}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[ticketx] ${signal} received, shutting down`);
    stopExpiryWorker();
    await closeRealtime();
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
    await closeRedis();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch(async (err) => {
  console.error('[ticketx] failed to start:', err.message);
  await prisma.$disconnect().catch(() => {});
  await closeRedis();
  process.exit(1);
});
