const path = require('path');
const express = require('express');
const cors = require('cors');
const config = require('./config');
const showsRouter = require('./routes/shows');
const bookingsRouter = require('./routes/bookings');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

const app = express();

app.disable('x-powered-by');
app.use(cors({ origin: config.corsOrigin }));
app.use(express.json({ limit: '100kb' }));

app.get('/health', (req, res) => res.json({ ok: true }));

app.use('/api/shows', showsRouter);
app.use('/api/bookings', bookingsRouter);

// Demo UI for watching seat updates live (open http://localhost:4000).
app.use(express.static(path.join(__dirname, '..', 'public')));

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
