const { Router } = require('express');
const bookingService = require('../services/bookingService');
const { requireAuth } = require('../middleware/auth');
const { uuid, optionalEnum } = require('../utils/validate');

const router = Router();
router.use(requireAuth);

// GET /api/bookings?status=PENDING   -> the logged-in user's bookings, newest first
router.get('/', async (req, res) => {
  const bookings = await bookingService.listBookings({
    userId: req.user.id,
    status: optionalEnum(req.query.status, bookingService.BOOKING_STATUSES, 'status'),
  });
  res.json({ bookings });
});

// GET /api/bookings/:bookingId
router.get('/:bookingId', async (req, res) => {
  const booking = await bookingService.getBooking({
    bookingId: uuid(req.params.bookingId, 'bookingId'),
    userId: req.user.id,
  });
  res.json({ booking });
});

// POST /api/bookings/:bookingId/cancel   -> releases a PENDING hold
router.post('/:bookingId/cancel', async (req, res) => {
  const booking = await bookingService.cancelBooking({
    bookingId: uuid(req.params.bookingId, 'bookingId'),
    userId: req.user.id,
  });
  res.json({ booking });
});

module.exports = router;
