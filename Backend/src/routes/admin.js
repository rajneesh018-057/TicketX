/**
 * Admin API (phase 7). Every route here needs a logged-in admin: app.js mounts
 * this router behind requireAuth and requireAdmin.
 */
const express = require('express');
const { AppError } = require('../utils/errors');
const authService = require('../services/authService');
const config = require('../config');
const { uploadShowImage } = require('../storage/showImages');
const tmdb = require('../catalog/tmdb');
const adminShows = require('../services/adminShowService');
const { positiveInt } = require('../utils/validate');

const router = express.Router();

// GET /api/admin  -> { user }: confirms the caller is an admin (the admin page checks this).
router.get('/', async (req, res) => {
  res.json({ user: await authService.getUser(req.user.id) });
});

// POST /api/admin/show-images  (body: the photo's bytes, Content-Type image/jpeg, png or webp)
// -> 201 { url, path }. The URL is then saved on a show (create or edit).
router.post(
  '/show-images',
  express.raw({ type: () => true, limit: config.storage.maxImageBytes }),
  async (req, res) => {
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!bytes.length) throw new AppError(400, 'BAD_REQUEST', 'Send the photo as the request body');
    res.status(201).json(await uploadShowImage(bytes));
  },
);

// GET /api/admin/shows  -> { shows: [...] }: every show, upcoming then past, each with `sales`
router.get('/shows', async (req, res) => {
  res.json({ shows: await adminShows.listShows() });
});

// GET /api/admin/shows/:showId  -> { show } with `sales`
router.get('/shows/:showId', async (req, res) => {
  res.json({ show: await adminShows.getShow(positiveInt(req.params.showId, 'showId')) });
});

// POST /api/admin/shows  { title, venue, startsAt, priceMinor, rows, seatsPerRow,
//                          imageUrl?, posterUrl?, description?, tmdbId? }  -> 201 { show }
router.post('/shows', async (req, res) => {
  res.status(201).json({ show: await adminShows.createShow(req.body) });
});

// PATCH /api/admin/shows/:showId  { any of the fields above except rows and seatsPerRow }  -> { show }
// null clears imageUrl, posterUrl, description or tmdbId.
router.patch('/shows/:showId', async (req, res) => {
  res.json({ show: await adminShows.editShow(positiveInt(req.params.showId, 'showId'), req.body) });
});

// POST /api/admin/shows/:showId/cancel  { reason? }  -> { show, cancel: { holdsReleased, bookingsCancelled, refundsStarted, alreadyCancelled } }
// Takes the show off sale, releases holds, cancels paid bookings and refunds them. Can't be undone; safe to repeat.
router.post('/shows/:showId/cancel', async (req, res) => {
  res.json(await adminShows.cancelShow(positiveInt(req.params.showId, 'showId'), req.body ?? {}));
});

// GET /api/admin/movies/search?q=interstellar[&year=2014]  -> { movies: [...] } from TMDB
router.get('/movies/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!q || q.length > 100) throw new AppError(400, 'BAD_REQUEST', 'q: 1 to 100 characters');
  let year;
  if (req.query.year !== undefined && req.query.year !== '') {
    year = Number(req.query.year);
    if (!Number.isInteger(year) || year < 1870 || year > 2100) throw new AppError(400, 'BAD_REQUEST', 'year: a year like 2014');
  }
  res.json({ movies: await tmdb.searchMovies(q, { year }) });
});

// GET /api/admin/movies/:tmdbId  -> { movie } with runtime and genres
router.get('/movies/:tmdbId', async (req, res) => {
  const id = Number(req.params.tmdbId);
  if (!Number.isInteger(id) || id < 1) throw new AppError(400, 'BAD_REQUEST', 'tmdbId must be a positive integer');
  res.json({ movie: await tmdb.getMovie(id) });
});

module.exports = router;
