# _later: full reference implementation

Complete versions of every file, written before we switched to building TicketX
phase by phase. Pieces get moved back into `Backend/` as each phase starts.
Nothing in here runs, and it isn't part of the app.

| Phase | Pieces that come back from here |
|-------|-------------------------------|
| 2 Booking (DB only)    | Booking/BookingSeat models, partial unique index, `services/bookingService.js` (hold), `middleware/auth.js`, `routes/bookings.js` |
| 3 Redis seat locks     | `redis/`, `docker-compose.yml`, `loadtest/race.js` |
| 4 WebSockets           | `realtime/`, `public/index.html` |
| 5 Payments             | Payment/IdempotencyKey models, `services/paymentGateway.js`, `middleware/idempotency.js` |
| 6 Expiry + consistency | `jobs/expiryWorker.js`, compensation path in `bookingService.js` |
