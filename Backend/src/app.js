const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const config = require('./config');
const { prisma } = require('./db/prisma');
const { pingRedis } = require('./redis/client');
const authRouter = require('./routes/auth');
const showsRouter = require('./routes/shows');
const bookingsRouter = require('./routes/bookings');
const webhooksRouter = require('./routes/webhooks');
const adminRouter = require('./routes/admin');
const { requireAuth, requireAdmin } = require('./middleware/auth');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

const app = express();

app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', config.trustProxy);
// credentials: true lets the browser send the refresh-token cookie.
app.use(cors({ origin: config.corsOrigins, credentials: true }));
// Before express.json: webhooks need the raw body to check their signature.
app.use('/api/webhooks', webhooksRouter);
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

// Liveness + dependency status.
// The app needs the database (503 without it). Without Redis it still works
// correctly but slower, so a Redis outage shows as "degraded", not down.
app.get('/health', async (req, res) => {
  const [dbUp, redisUp] = await Promise.all([
    prisma.$queryRaw`SELECT 1`.then(() => true, () => false),
    pingRedis(),
  ]);
  res.status(dbUp ? 200 : 503).json({
    ok: dbUp,
    db: dbUp ? 'up' : 'down',
    redis: redisUp ? 'up' : 'down',
    ...(dbUp && !redisUp && { degraded: 'Redis is unavailable; bookings go straight to the database' }),
  });
});

app.use('/api/auth', authRouter);
app.use('/api/shows', showsRouter);
app.use('/api/admin', requireAuth, requireAdmin, adminRouter);
app.use('/api/bookings', bookingsRouter);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
