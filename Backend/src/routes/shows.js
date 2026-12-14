const { Router } = require('express');
const showService = require('../services/showService');
const bookingService = require('../services/bookingService');
const { requireAuth } = require('../middleware/auth');
const { positiveInt, seatIdList } = require('../utils/validate');
const config = require('../config');

const router = Router();

router.get('/', async (req, res) => {
  res.json({ shows: await showService.listShows() });
});

router.get('/:showId/seats', async (req, res) => {
  res.json(await showService.getSeatMap(positiveInt(req.params.showId, 'showId')));
});

// POST /api/shows/:showId/holds  { seatIds: [1, 2] }  (Authorization: Bearer <token>)
// Holds the seats and returns a PENDING booking that must be paid before it expires.
router.post('/:showId/holds', requireAuth, async (req, res) => {
  const booking = await bookingService.holdSeats({
    showId: positiveInt(req.params.showId, 'showId'),
    userId: req.user.id,
    seatIds: seatIdList(req.body?.seatIds, config.booking.maxSeatsPerBooking),
  });
  res.status(201).json({ booking });
});

module.exports = router;
