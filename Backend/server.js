const http = require('http');
const config = require('./src/config');
const app = require('./src/app');
const { prisma } = require('./src/db/prisma');
const { connectRedis, closeRedis } = require('./src/redis/client');
const { initRealtime, closeRealtime } = require('./src/realtime/socket');
const { startRefundRetries } = require('./src/payments/refunds');
const { startHoldExpiry } = require('./src/services/expiryService');
const { startPaymentReconciler } = require('./src/payments/reconcile');
const { startConsistencyChecks } = require('./src/services/consistencyService');

async function main() {
  // Fail fast if the database is unreachable: nothing works without it.
  await prisma.$queryRaw`SELECT 1`;
  // Redis is optional: if it's down we log it and keep retrying in the background.
  await connectRedis();

  const server = http.createServer(app);
  // Live seat updates (Socket.IO) share the API's port.
  initRealtime(server);
  server.listen(config.port, () => {
    console.log(`[ticketx] listening on http://localhost:${config.port}`);
  });
  // Finishes refunds that Razorpay couldn't take at the time (every minute).
  const stopRefundRetries = startRefundRetries();
  // Releases holds that ran out without being paid (every 15 s).
  const stopHoldExpiry = startHoldExpiry();
  // Settles payments left open: a lost reply, a closed tab (every 30 s).
  const stopReconciler = startPaymentReconciler();
  // Finds and repairs data that got out of line; reports money problems (every 5 min).
  const stopConsistencyChecks = startConsistencyChecks();

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[ticketx] ${signal} received, shutting down`);
    stopRefundRetries();
    stopHoldExpiry();
    stopReconciler();
    stopConsistencyChecks();
    // Disconnects live clients, then closes the HTTP server.
    await closeRealtime();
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
