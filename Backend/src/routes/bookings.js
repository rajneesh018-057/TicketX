const { Router } = require('express');
const bookingService = require('../services/bookingService');
const paymentService = require('../services/paymentService');
const { requireAuth } = require('../middleware/auth');
const { uuid, optionalEnum, idempotencyKey, providerId } = require('../utils/validate');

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

// POST /api/bookings/:bookingId/cancel
// -> releases a PENDING hold, or cancels a paid booking (until 2 hours before
//    the show, CANCEL_CUTOFF_MS) and refunds it in full. Safe to repeat.
router.post('/:bookingId/cancel', async (req, res) => {
  const booking = await bookingService.cancelBooking({
    bookingId: uuid(req.params.bookingId, 'bookingId'),
    userId: req.user.id,
  });
  res.json({ booking });
});

// POST /api/bookings/:bookingId/payments   (Idempotency-Key: <random, one per payment attempt>)
// -> { payment, checkout }: the Razorpay order to open in Checkout. Repeats return the same order.
router.post('/:bookingId/payments', async (req, res) => {
  const result = await paymentService.startPayment({
    bookingId: uuid(req.params.bookingId, 'bookingId'),
    userId: req.user.id,
    idempotencyKey: idempotencyKey(req.get('idempotency-key')),
  });
  res.status(201).json(result);
});

// POST /api/bookings/:bookingId/payments/verify
//   { razorpay_order_id, razorpay_payment_id, razorpay_signature }   (as Checkout returns them)
// -> { booking }: CONFIRMED, seats BOOKED. Safe to repeat.
router.post('/:bookingId/payments/verify', async (req, res) => {
  const body = req.body ?? {};
  const result = await paymentService.confirmPayment({
    bookingId: uuid(req.params.bookingId, 'bookingId'),
    userId: req.user.id,
    orderId: providerId(body.razorpay_order_id, 'order', 'razorpay_order_id'),
    paymentId: providerId(body.razorpay_payment_id, 'pay', 'razorpay_payment_id'),
    signature: body.razorpay_signature,
  });
  res.json(result);
});

module.exports = router;
