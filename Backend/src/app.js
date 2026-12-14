const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const config = require('./config');
const { prisma } = require('./db/prisma');
const authRouter = require('./routes/auth');
const showsRouter = require('./routes/shows');
const bookingsRouter = require('./routes/bookings');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

const app = express();

app.disable('x-powered-by');
// credentials: true lets the browser send the refresh-token cookie.
app.use(cors({ origin: config.corsOrigins, credentials: true }));
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

// Liveness + database reachability.
app.get('/health', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ok: true, db: 'up' });
  } catch {
    res.status(503).json({ ok: false, db: 'down' });
  }
});

app.use('/api/auth', authRouter);
app.use('/api/shows', showsRouter);
app.use('/api/bookings', bookingsRouter);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
