const http = require('http');
const config = require('./src/config');
const app = require('./src/app');
const { prisma } = require('./src/db/prisma');
const { connectRedis, closeRedis } = require('./src/redis/client');

async function main() {
  // Fail fast if the database is unreachable: nothing works without it.
  await prisma.$queryRaw`SELECT 1`;
  // Redis is optional: if it's down we log it and keep retrying in the background.
  await connectRedis();

  const server = http.createServer(app);
  server.listen(config.port, () => {
    console.log(`[ticketx] listening on http://localhost:${config.port}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[ticketx] ${signal} received, shutting down`);
    await new Promise((resolve) => server.close(resolve));
    await Promise.allSettled([prisma.$disconnect(), closeRedis()]);
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch(async (err) => {
  console.error('[ticketx] failed to start:', err.message);
  await Promise.allSettled([prisma.$disconnect(), closeRedis()]);
  process.exit(1);
});
