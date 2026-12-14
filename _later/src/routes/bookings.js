const { Router } = require('express');
const bookingService = require('../services/bookingService');
const { requireUser } = require('../middleware/auth');
const { idempotency } = require('../middleware/idempotency');
const { uuid } = require('../utils/validate');
const { badRequest } = require('../utils/errors');

const router = Router();
router.use(requireUser);

router.get('/', async (req, res) => {
  res.json({ bookings: await bookingService.listBookings(req.userId) });
});

router.get('/:bookingId', async (req, res) => {
  res.json({ booking: await bookingService.getBooking(uuid(req.params.bookingId, 'bookingId'), req.userId) });
});

// body: { simulate?: 'success' | 'fail' }  (payment simulator only)
router.post('/:bookingId/pay', idempotency(), async (req, res) => {
  const simulate = req.body?.simulate;
  if (simulate !== undefined && simulate !== 'success' && simulate !== 'fail') {
    throw badRequest("simulate must be 'success' or 'fail'");
  }
  const booking = await bookingService.payBooking({
    bookingId: uuid(req.params.bookingId, 'bookingId'),
    userId: req.userId,
    idempotencyKey: req.get('Idempotency-Key'),
    simulate,
  });
  res.json({ booking });
});

// Cancels a pending booking, or refunds a confirmed one.
router.post('/:bookingId/cancel', idempotency(), async (req, res) => {
  const booking = await bookingService.cancelBooking({
    bookingId: uuid(req.params.bookingId, 'bookingId'),
    userId: req.userId,
  });
  res.json({ booking });
});

module.exports = router;
