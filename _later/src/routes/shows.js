const { Router } = require('express');
const showService = require('../services/showService');
const bookingService = require('../services/bookingService');
const { requireUser } = require('../middleware/auth');
const { idempotency } = require('../middleware/idempotency');
const { positiveInt, seatIdList } = require('../utils/validate');
const config = require('../config');

const router = Router();

router.get('/', async (req, res) => {
  res.json({ shows: await showService.listShows() });
});

router.get('/:showId/seats', async (req, res) => {
  res.json(await showService.getSeatMap(positiveInt(req.params.showId, 'showId')));
});

// Hold seats -> creates a PENDING booking that must be paid before it expires.
router.post('/:showId/holds', requireUser, idempotency({ required: false }), async (req, res) => {
  const booking = await bookingService.holdSeats({
    showId: positiveInt(req.params.showId, 'showId'),
    userId: req.userId,
    seatIds: seatIdList(req.body?.seatIds, config.maxSeatsPerBooking),
  });
  res.status(201).json({ booking });
});

module.exports = router;
