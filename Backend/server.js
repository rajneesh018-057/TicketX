const http = require('http');
const config = require('./src/config');
const app = require('./src/app');
const { prisma } = require('./src/db/prisma');

async function main() {
  // Fail fast if the database is unreachable.
  await prisma.$queryRaw`SELECT 1`;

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
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch(async (err) => {
  console.error('[ticketx] failed to start:', err.message);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
