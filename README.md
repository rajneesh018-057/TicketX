# TicketX

A movie ticket booking system built for many people trying to buy the same seat at once: live seat maps, Redis seat locks, and Razorpay payments with refunds. **Live demo: [ticketx-web.onrender.com](https://ticketx-web.onrender.com)** (test mode, no real money; the free server may take a minute to wake up).

![Two browser windows on the same show. In window 1 Asha picks seats D5 and D6 and holds them; in window 2 they turn to "on hold" at once. Asha pays, and in window 2 they turn grey: booked.](docs/demo.gif)

## Architecture

```mermaid
flowchart LR
  browser["Browser<br/>React app"]
  web["nginx<br/>serves the app,<br/>forwards /api and /socket.io"]
  api["API servers<br/>Node.js + Express<br/>one or more"]
  pg[("PostgreSQL<br/>Supabase")]
  redis[("Redis<br/>seat locks,<br/>Socket.IO pub/sub")]
  rzp["Razorpay"]

  browser -- "HTTPS: shows, holds, payments" --> web
  browser <-. "Socket.IO: live seat updates" .-> web
  web --> api
  api -- "bookings and payments<br/>(source of truth)" --> pg
  api -- "seat locks, events<br/>shared between servers" --> redis
  browser -- "pays in Checkout" --> rzp
  api -- "verify, capture, refund" --> rzp
  rzp -- "webhooks" --> api
```

- **API servers** keep no state of their own, so you can run several. Socket.IO events go through Redis, so a seat held through one server shows up live for people connected to another.
- **Background jobs** run in every server: they release holds that ran out, settle payments whose reply was lost (by asking Razorpay), retry refunds, and check the data for problems.
- **Razorpay** is asked directly before a booking is confirmed. The webhook is the backup for a customer who closed the tab mid-payment.

## How double booking is prevented

Two layers: a fast check turns most people away, and the database has the final word.

1. **Redis lock first.** Holding seats runs one Lua script in Redis. It checks every seat's key (`seatlock:{show:<id>}:<seatId>`) and, only if all are free, sets them all with an expiry equal to the hold (5 minutes). Lua scripts run atomically, so when 300 people press Hold on the same seat, one gets the lock and the other 299 are refused in about a millisecond, without touching the database. Only the lock's owner can release it.
2. **The database decides.** The winner's booking is written in a transaction, and a partial unique index allows at most one active booking per seat:
   ```sql
   CREATE UNIQUE INDEX booking_seats_one_active_per_seat ON booking_seats (seat_id) WHERE active;
   ```
   Even if Redis gave a wrong answer (a lock expired early or was wiped), Postgres refuses the second booking and that user gets `409 SEAT_UNAVAILABLE`. When the database refuses, the Redis lock is released again.
3. **When Redis is down,** seat locking is skipped: if Redis isn't connected or doesn't answer within 1 second, requests go straight to the database, which is still correct, only slower. `/health` reports `"redis": "down"`, the server reconnects by itself, and once Redis is back, browsers are told to reload their seat maps, since live updates sent in the meantime may have been missed.

Paying is guarded the same way. The booking row is locked while a payment confirms it, so a payment and a cancel can't both win. Money that arrives for a booking that can no longer be confirmed is refunded automatically.

## Race-test results

`npm run race` sends every hold request for one seat at the same moment, then checks that the database holds exactly one active booking for it. These runs used local Postgres and Redis in Docker, with the same server and data, Redis seat locks off and then on:

| Users at once | Redis locks | Winners | p50 | p95 | Throughput |
|--------------:|:-----------:|--------:|----:|----:|-----------:|
| 100 | off | 1 | 2.63 s | 2.69 s | 36.8 req/s |
| 100 | on | **1** | **0.84 s** | **0.93 s** | **101.1 req/s** |
| 300 | off | 1 | 5.43 s | 5.69 s | 51.6 req/s |
| 300 | on | **1** | **1.57 s** | **1.78 s** | **159.5 req/s** |

Exactly one winner in every run, with or without Redis, and about 3 times faster with it. Against Supabase without Redis, 300 users took 43.9 s (see [Race test](#race-test)).

Two more race tests fire payments, cancels, releases and expiry sweeps at the same moment, across 10 scenarios ([payments](#payment-race-test), [expiry](#expiry-race-test)). In every run: no money lost or taken twice, every refund recorded, and no seat ever in two bookings.

## Tech stack

- **Backend:** Node.js 20+, Express 5, Prisma 7 (`@prisma/adapter-pg`), PostgreSQL on Supabase, Redis 7 (ioredis), Socket.IO with a Redis adapter, Razorpay; argon2id passwords, JWT access tokens and rotating refresh cookies
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS 4, React Router, Socket.IO client
- **Admin extras:** TMDB for movie posters, Supabase Storage for uploaded photos
- **Running it:** Docker (nginx serves the frontend), deployed on Render from `render.yaml`

## Setup

```bash
docker compose up -d        # Redis on localhost:6381 (from the project root)
cd Backend
npm install                 # also generates the Prisma client
cp .env.example .env        # then fill in your Supabase connection strings
npm run db:deploy           # apply migrations
npm run db:seed             # two demo shows, 96 seats each
npm run dev                 # http://localhost:4000
```

Then the frontend, in a second terminal (see [Frontend/README.md](Frontend/README.md)):

```bash
cd Frontend
npm install
npm run dev                 # http://localhost:5173
```

### Redis

Redis speeds up seat locking, but **it isn't required for correctness**. The
database's unique index still prevents double booking on its own. If Redis is down,
the server still starts, `/health` reports `"redis": "down"` with a `degraded` note,
and bookings go straight to the database, more slowly. When Redis comes back, the
server reconnects automatically.

**Seat locks.** Holding seats first locks each seat in Redis
(`seatlock:{show:<id>}:<seatId>`, see `Backend/src/redis/seatLocks.js`): all seats
or none, in one Lua script, for as long as the hold lasts. A request for a seat
someone has locked is refused at once, with one small query to name the seat,
instead of the full booking work. Only the user who locked a seat can unlock it:
releasing a hold unlocks its seats, and so does a hold that the database refuses.
If Redis is down, slow (over 1 s) or was emptied, requests go on to the database,
which still decides. `npm run db:reset` also clears the seat locks, because seat
ids start again at 1.

### Supabase connection strings

In Supabase: **Connect** (top bar) → **ORMs** → **Prisma**.

- `DATABASE_URL`: transaction pooler, port **6543**. The API server uses it.
- `DIRECT_URL`: session pooler, port **5432**. Prisma migrations use it, and they don't work through the 6543 pooler.

## Build phases

Built one phase at a time. The sections below explain each part.

| Phase | Status | What it adds |
|-------|--------|--------------|
| 1 Base                 | ✅ done | Express API, Prisma + Supabase Postgres, shows and seat map (read-only) |
| Auth                   | ✅ done | Register / login with email or username, JWT access + rotating refresh tokens |
| 2 Booking (DB only)    | ✅ done | Hold seats; the database prevents double booking |
| 3 Redis seat locks     | ✅ done | Atomic Redis locks, race test with many concurrent users |
| Frontend               | ✅ done  | React app: auth, shows, seat map, my bookings |
| 4 WebSockets           | ✅ done | Live seat updates with Socket.IO |
| 5 Payments             | ✅ done | Razorpay checkout, simulated gateway for tests, idempotency keys, refunds, payment race test |
| 6 Expiry + consistency | ✅ done | Unpaid holds released automatically, payments left open settled with the gateway, Razorpay webhook, consistency check and repair, expiry race test |
| 7 Admin                | ✅ done | Admin role and pages: create, edit and cancel shows (cancelling refunds every paid booking), sales per show, movie posters from TMDB, show photos in Supabase Storage |

## API

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/health` | - | Database and Redis status (503 only if the database is down) |
| POST | `/api/auth/register` | - | `{ email, username, password }` → user + access token, sets refresh cookie |
| POST | `/api/auth/login` | - | `{ login, password }`, where `login` is an email or a username |
| POST | `/api/auth/refresh` | cookie | New access token; rotates the refresh cookie |
| POST | `/api/auth/logout` | cookie | Revokes the refresh token, clears the cookie |
| GET | `/api/auth/me` | Bearer | The logged-in user |
| GET | `/api/shows` | - | Upcoming shows with available seat counts |
| GET | `/api/shows/:showId/seats` | - | Seat map: each seat `AVAILABLE`, `HELD` or `BOOKED`, plus a summary of counts |
| POST | `/api/shows/:showId/holds` | Bearer | `{ seatIds: [..] }` → PENDING booking holding the seats for 5 min (max 10 seats, one hold per show per user) |
| GET | `/api/bookings` | Bearer | Your bookings, newest first (latest 50). Optional `?status=PENDING\|CONFIRMED\|CANCELLED\|EXPIRED` |
| GET | `/api/bookings/:bookingId` | Bearer | One of your bookings (someone else's returns 404) |
| POST | `/api/bookings/:bookingId/cancel` | Bearer | Releases a pending hold, or cancels a paid booking until 2 hours before the show and refunds it in full. Safe to repeat |

### Admin pages

Admins get an **Admin** link in the header (`npm run admin:grant -- <username>` makes someone an admin):

- `/admin`: every show, upcoming then past, with its status (on sale, over, cancelled), money taken, refunds, and a seat bar in the seat map's colours.
- `/admin/shows/new`: search TMDB for the movie (fills in the name, poster, wide picture and description), or upload your own photos; then venue, date and time (in your browser's time zone), price and seat layout.
- `/admin/shows/:id`: sales, editing (everything except the seat layout), and cancelling, which explains what will happen and asks for a tick before it runs.

### Admin API

Needs a Bearer token of an admin (`npm run admin:grant`): guests get 401, other users 403.

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/admin` | Confirms the caller is an admin |
| GET | `/api/admin/shows` | Every show, upcoming (soonest first) then past, each with `sales`: seats total / booked / held / available, confirmed bookings, revenue and refunds (paise) |
| GET | `/api/admin/shows/:showId` | One show with `sales` |
| POST | `/api/admin/shows` | `{ title, venue, startsAt, priceMinor, rows, seatsPerRow }` plus optional `imageUrl, posterUrl, description, tmdbId` → 201. `startsAt` needs a time zone (`2027-01-05T18:30:00+05:30`), in the next 2 years. Price ₹1 to ₹50,000 a seat in paise. Up to 26 rows (A-Z) of 40 seats |
| PATCH | `/api/admin/shows/:showId` | Any of those fields except the seat layout, which is fixed once a show exists. `null` clears a picture, the description or `tmdbId`. Price changes don't touch existing bookings. A replaced photo is deleted from Storage unless another show uses it |
| POST | `/api/admin/shows/:showId/cancel` | `{ reason? }` → `{ show, cancel: { holdsReleased, bookingsCancelled, refundsStarted, alreadyCancelled } }`. Takes the show off sale, releases its holds, cancels its paid bookings and refunds them in full (reason `SHOW_CANCELLED`). Can't be undone, and a show that has started can't be cancelled. Safe to repeat |
| POST | `/api/admin/show-images` | The photo's bytes (JPEG, PNG or WebP, up to 5 MB) → 201 `{ url, path }` |
| GET | `/api/admin/movies/search?q=&year=` | Movies from TMDB: `tmdbId`, title, year, overview, poster and backdrop URLs |
| GET | `/api/admin/movies/:tmdbId` | One movie, with runtime and genres |

Pictures on a show must be photos uploaded here or TMDB images; any other URL is refused.

**Cancelling a show** happens in one transaction: the show is marked cancelled, every hold and paid booking is cancelled, the seats are freed and each payment is marked REFUNDING. The refunds are then sent in the background, a few at a time; any that fail are retried by the refund loop, and `sales.refundsPending` shows how many are still owed. A hold being made at that moment either finishes first and is cancelled too, or waits and is refused (`SHOW_CANCELLED`): new holds lock the show row (`FOR KEY SHARE`), which the cancel takes `FOR UPDATE`. A payment still open for a cancelled hold is refused before any money is taken. Everyone watching the show gets a `show:cancelled` event and sees it cancelled; customers see it on My bookings with their refund.

### Live seat updates (Socket.IO)

Socket.IO runs on the API's port (`/socket.io`). No login is needed: watching seats is public, like the seat map.

| Direction | Event | Data |
|-----------|-------|------|
| client → server | `show:join` | `showId` → ack `{ ok: true, showId }`. Leaves any show joined before |
| client → server | `show:leave` | `showId` → ack `{ ok: true }` |
| server → client | `seats:changed` | `{ showId, seatIds: [..], status: "HELD" \| "AVAILABLE" }` |
| server → client | `seats:resync` | none: reload the seat map (sent after a Redis outage) |
| server → client | `show:cancelled` | `{ showId }`: an admin cancelled the show; reload it |

`seats:changed` is sent right after the database commits a hold or a release, so events arrive in the order the changes happened. It doesn't say who holds the seats. Refused holds send nothing. After a reconnect, reload the seat map: changes made while disconnected are not resent.

**In the frontend,** the show page joins its show's room and applies each change to the seat map as it arrives, so seats turn "on hold" or "free" without a reload. A seat you picked that someone else takes drops out of your picks, with a note saying which. After every (re)connect and on `seats:resync`, the page reloads the seat map, and only changes that arrived after that request started are applied on top. A small note above the map shows "Seats update live", or "Reconnecting…" while the connection is down.

**Tested end to end** (local databases): two backends sharing one Redis, real browsers on each. Holds through one backend show up in a browser on the other in about 60–120 ms. With Redis stopped, each backend keeps updating its own browsers. When Redis is back, the other browsers reload their seat maps by themselves. During a rush of 22 users holding and releasing through both backends, all four browsers ended up showing exactly what the database holds.

**Several backend processes:** updates are shared through Redis pub/sub (`@socket.io/redis-adapter`), so a hold made on one server reaches browsers on every server. Messages are published on the same Redis connection that unlocks seats, which keeps "released" before the next "held" even across servers. If Redis is down, each server still updates its own browsers. When it's back, browsers get `seats:resync` because they may have missed changes from other servers. Pub/sub ignores the database number in `REDIS_URL`, so setups sharing one Redis need different `REALTIME_CHANNEL` names (default `ticketx`).

### How auth works

- Passwords are hashed with **argon2id**. Emails and usernames are stored lowercase, so they're unique regardless of case.
- **Access token:** a JWT (HS256) valid for 15 minutes. Send it as `Authorization: Bearer <token>`.
- **Refresh token:** a random 32-byte value valid for 7 days, kept in an httpOnly cookie (`ticketx_rt`, path `/api/auth`). Only its SHA-256 hash is stored.
- **Rotation:** every refresh revokes the old token. If a replaced token is used again, it's treated as stolen and **all sessions of that user are revoked**. For 10 seconds after the replacement it's still accepted, because a quick page reload can resend the old cookie before the new one arrives.
- **Login errors** are identical for an unknown user and a wrong password, so they don't reveal which accounts exist. Failed logins are limited to 10 per 15 minutes per IP.
- **Supabase lock-down:** Row Level Security is on for every table, with no policies. Supabase's public REST API can't read anything; the backend connects as the table owner, so RLS doesn't affect it.

Errors always look like `{ "error": { "code": "NOT_FOUND", "message": "..." } }`.

## Payments (phase 5)

`PAYMENT_GATEWAY` picks how payments are taken: `razorpay` (the default when `RAZORPAY_KEY_ID` is set) or `simulated` (no account, no real money; for tests and demos). The server refuses to start with any other value, or with `razorpay` and no keys. `POST /api/bookings/:id/payments` answers with `checkout.provider`, so the frontend knows which way to pay.

### Razorpay (Standard Web Checkout, test mode)

Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in `Backend/.env` (Dashboard > Account & Settings > API Keys, **Test Mode**). The secret stays on the server; the browser only ever gets the key id.

1. **Pay** on a hold calls `POST /api/bookings/:id/payments` with an `Idempotency-Key` header. The backend creates a Razorpay order for the booking's amount (or reuses the one already open for it) and returns what Checkout needs.
2. The browser opens Razorpay Checkout. Card, UPI or bank details are entered there, never on our site.
3. Checkout returns `razorpay_order_id`, `razorpay_payment_id` and `razorpay_signature`, which the browser sends to `POST /api/bookings/:id/payments/verify`.
4. The backend checks the signature (HMAC-SHA256 with the key secret), asks Razorpay for the payment's real amount and status (capturing it if needed), then in one transaction marks the booking CONFIRMED, its seats BOOKED and the payment SUCCEEDED. Everyone watching the show sees the seats turn booked.

If the booking was released while the customer was paying (or was already paid by another payment), the payment is refunded at once. Confirming is safe to repeat, and the browser retries it if the network fails; the payment row is locked while confirming, so the same payment confirmed twice at once is settled once.

To pay in test mode: enter any valid-looking Indian mobile number, choose **Netbanking**, pick a bank, and click **Success** (or **Failure**) on Razorpay's demo bank page. Test cards are listed in Razorpay's docs.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/bookings/:bookingId/payments` | Bearer + `Idempotency-Key` | Start paying a hold: the Razorpay order for Checkout (`checkout.provider: "razorpay"`) |
| POST | `/api/bookings/:bookingId/payments/verify` | Bearer | `{ razorpay_order_id, razorpay_payment_id, razorpay_signature }` → the CONFIRMED booking |

### Refunds

A paid booking can be cancelled from **My bookings** until 2 hours before the show (`CANCEL_CUTOFF_MS`), for a full refund. The seats go back on sale straight away, and everyone watching the show sees them free up.

The database and the payment gateway can't share a transaction, so a refund happens in two steps (`src/payments/refunds.js`):

1. One database transaction cancels the booking, frees its seats and marks the payment **REFUNDING** with a reason (`CUSTOMER_CANCELLED`, `BOOKING_RELEASED`, `DUPLICATE_PAYMENT` or `SHOW_CANCELLED`). From then on the refund is owed and can't be lost.
2. The gateway is asked to refund, and the payment becomes **REFUNDED** with the gateway's refund id.

If the gateway can't be reached, the cancel still succeeds and the booking shows the refund as on its way. A retry loop on the server (every minute), or the same cancel sent again, finishes it. Retrying never refunds twice: Razorpay accepts a full refund only once, and when it refuses a second one, the refund the earlier try made is looked up and recorded. The simulated gateway answers a second refund of the same charge with the first one.

Bookings carry `cancelBy` (when a paid booking stops being cancellable) and `refunds` (`PENDING` or `ISSUED`, with amount and reason).

### Simulated gateway (`PAYMENT_GATEWAY=simulated`)

No real money moves. `src/payments/gateway.js` simulates a payment provider (like Razorpay or Stripe) and keeps its own ledger in the `sim_gateway_charges` table. Card details never reach the backend: the client sends a token, and test tokens pick the outcome. In the app, **Pay** opens a small test payment form where you pick the outcome.

1. `POST /api/bookings/:id/payments` (with an `Idempotency-Key`) creates the payment, or returns the one already open for the booking: `checkout.paymentId` and `checkout.testTokens`.
2. `POST /api/bookings/:id/payments/:paymentId/charge` with `{ "token": "tok_success" }` charges it and confirms the booking, the same way as Razorpay (step 4 above).

The payment's id is the gateway's idempotency key, so charging the same payment again never charges twice. That is how a lost reply is recovered: send the charge again (the frontend does, up to 4 times). If the hold was released in between, the charge is found and refunded. A declined payment (`402 PAYMENT_DECLINED`) or a gateway outage (`502`) leaves the payment `FAILED`; paying again starts a new payment.

| Token | Result |
|-------|--------|
| `tok_success` | Charged |
| `tok_slow` | Charged, after `GATEWAY_SLOW_MS` (default 5 s) |
| `tok_declined` | Declined by the bank (nothing charged) |
| `tok_insufficient_funds` | Declined: not enough money (nothing charged) |
| `tok_unavailable` | Gateway down, try again (nothing charged) |
| `tok_lost_reply` | Charged, but the reply is lost, so the caller can't tell |

Like real providers, the gateway honours idempotency keys: charging again with a key it has seen returns the first charge. Every call waits `GATEWAY_LATENCY_MS` (default 300 ms), like a network round trip.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/bookings/:bookingId/payments` | Bearer + `Idempotency-Key` | Start paying a hold: `checkout.provider: "simulated"`, `paymentId`, `testTokens` |
| POST | `/api/bookings/:bookingId/payments/:paymentId/charge` | Bearer | `{ token }` → the CONFIRMED booking. Safe to repeat |

Each payment attempt is a row in `payments` (provider `razorpay` or `simulated`). The database allows **at most one SUCCEEDED payment per booking** (`payments_one_success_per_booking`, a partial unique index), so a booking can't be charged twice even by two different requests.

## Expiry and consistency (phase 6)

### Holds that run out

A hold lasts 5 minutes (`HOLD_TTL_MS`). When it runs out without being paid, a sweep on the server (every 15 s, `HOLD_SWEEP_MS`) marks the booking **EXPIRED** and releases its seats like a release would: they're free in the seat map, everyone watching the show sees them free up, and their Redis locks go. Releasing an expired hold yourself just returns it, and paying for one is refused with `409 HOLD_EXPIRED`.

- **A payment still open** (for example the customer paid at the last second and confirming is under way) gives the hold 2 more minutes (`HOLD_PAYMENT_GRACE_MS`). Money that arrives in that time confirms the booking as usual.
- **Money that arrives after the hold expired** is refunded at once (`BOOKING_RELEASED_REFUNDED`), and the seats stay free.
- **Several servers** can sweep at the same time: each booking is locked while it's expired (`FOR UPDATE SKIP LOCKED`, the same row lock paying and cancelling take), so a booking is expired once, and one that a payment or cancel is working on is left for the next sweep (`src/services/expiryService.js`).

### Payments left open

A payment stays open (PROCESSING) until the browser reports back. If that never happens (the tab was closed after paying in Razorpay Checkout, or the reply to a charge was lost), money may have been taken without the booking being confirmed. Every 30 s (`PAYMENT_RECONCILE_MS`) the server checks payments that have been open for over a minute (`PAYMENT_STUCK_AFTER_MS`) with the gateway (`src/payments/reconcile.js`):

| What the gateway says | What happens |
|-----------------------|--------------|
| Money came in (Razorpay: a captured or authorized payment on the order; authorized ones are captured) | Settled like any payment: the booking is confirmed, or the money is refunded if the hold is gone |
| Nothing paid, and the hold is still running | Left open: the customer may still pay |
| Nothing paid, the hold is gone, and the payment is over 30 min old (`PAYMENT_ABANDON_AFTER_MS`) | Closed as FAILED (`abandoned`). Money paid into it later through a Checkout window left open is still found and refunded |
| Money came in, but not the amount or currency expected | Left open and reported in the log every time, for a person to check |
| The gateway can't be reached | Left open; checked again next time |

Settling takes the same row locks as the customer's own request, so the check and a customer coming back at the same moment confirm the booking once. Together with the hold grace above, money that arrives in the last seconds of a hold is checked before the hold is released.

### Razorpay webhook

With the webhook set up, Razorpay tells the server about a payment as soon as it happens, so a booking paid for in a tab that was then closed is confirmed within seconds instead of at the next check above (which stays as the fallback).

1. Razorpay Dashboard → **Account & Settings → Webhooks → Add new webhook**.
2. URL: `https://<public address>/api/webhooks/razorpay`. Razorpay must be able to reach it, so on your own machine use a tunnel (for example `cloudflared tunnel --url http://localhost:4000` or `ngrok http 4000`).
3. Secret: any random string. Put the same one in `RAZORPAY_WEBHOOK_SECRET` in `Backend/.env`.
4. Events: `payment.authorized`, `payment.captured`, `order.paid`, and `refund.failed` (only logged, for a person to check).

A request without a valid `X-Razorpay-Signature` (HMAC-SHA256 of the raw body with the secret) is refused. Even a valid one only says which order to look at: the payment's amount and status are asked of Razorpay's API, and it is settled the same way as every other payment, so a webhook can arrive late, twice, or at the same moment as the customer's own confirmation. If Razorpay's API can't be reached, the webhook is answered `503` and Razorpay sends it again.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/webhooks/razorpay` | `X-Razorpay-Signature` | Razorpay events → `{ ok, outcome }`: `confirmed`, `refunded`, `open`, `closed` (already settled), `unknown order`, `ignored` |

### Consistency check

The database's own rules already make the worst states impossible (a seat in two active bookings, two successful payments for one booking). A check, every 5 minutes on the server (`CONSISTENCY_CHECK_MS`) and as `npm run check:consistency`, looks for the rest: states no code path should leave behind, but a bug, a crash between two steps or a manual edit could (`src/services/consistencyService.js`).

| Check | Found when | Done |
|-------|-----------|------|
| `seats_held_by_closed_booking` | A cancelled or expired booking still holds a seat | Repaired: the seat is let go |
| `seat_status_mismatch` | A seat is BOOKED with no paid booking, or in a paid booking but not BOOKED | Repaired: status set from the bookings |
| `stale_seat_locks` | A Redis seat lock (over 30 s old) with no hold behind it, or with no expiry | Repaired: that exact lock is deleted |
| `confirmed_without_payment` | A CONFIRMED booking with no successful payment | Reported |
| `money_kept_without_booking` | A successful payment for a booking that isn't CONFIRMED | Reported |
| `confirmed_without_seats` | A CONFIRMED booking that holds no seats | Reported |
| `refund_owed_long` | A refund owed for over 15 minutes | Reported (the retry loop keeps trying) |
| `payment_open_long` | A payment still open after twice `PAYMENT_ABANDON_AFTER_MS` | Reported |
| `gateway_charge_not_recorded` | A simulated gateway charge not recorded on its payment | Reported |

Only mechanical problems are repaired; anything about money is reported for a person, because the right fix depends on what actually happened. Repairs are safe while people are booking: each locks the row it fixes, checks again with a fresh read, and only then changes it, and every repaired seat is broadcast to people watching the show. Tested by repairing in a loop while payments and cancels ran, and with the check every 2 s during the payment race test: nothing was repaired by mistake.

## Docker

Both apps have a Dockerfile, and `docker-compose.yml` runs everything together:

```bash
docker compose --profile app up -d --build                     # Redis, the API and the web app
docker compose --profile app run --rm backend npx prisma migrate deploy   # once per release
# open http://localhost:8080
docker compose --profile app down
```

`docker compose up -d` on its own still starts only Redis, for `npm run dev`.

| Image | What's in it |
|-------|--------------|
| `Backend/Dockerfile` | Node 24, the API and Socket.IO on port 4000. It runs as a non-root user, has a health check on `/health`, and shuts down cleanly on SIGTERM. Settings come only from environment variables: no `.env` goes into the image. The Prisma CLI is kept in the image so the same image can run migrations. |
| `Frontend/Dockerfile` | The built React app, served by nginx on `PORT` (default 8080). nginx forwards `/api`, `/health` and `/socket.io` (WebSocket) to `BACKEND_URL`, so the browser sees one site, as with Vite in development: no CORS, and the refresh cookie works. Built files are cached for a year; pages are never cached, so a new release shows at once. |

Under Compose, the backend reads `Backend/.env` and overrides a few settings for containers:
- `REDIS_URL` points to the `redis` service.
- `TRUST_PROXY=1`: the API trusts nginx's `X-Forwarded-For`, so rate limits count real client IPs. Add one for each proxy in front, such as a platform's load balancer.
- `CORS_ORIGIN` is `http://localhost:8080`.
- `COOKIE_SECURE=false`, because `localhost` has no HTTPS. Behind HTTPS, leave it out: it defaults to true in production.

**Building on OneDrive:** Docker's builder can't read OneDrive's cloud files, and the build fails with `invalid file request`. Build from a clone outside OneDrive, or let the deploy platform build from GitHub.

**Tested** (local Postgres, simulated gateway, everything through nginx on :8080): `race:payments` passed, sign-up and the refresh cookie worked, Socket.IO connected over WebSocket, and the browser pay flow passed 10/10.

### Deploy on Render

`render.yaml` is a Render Blueprint for three free services in Singapore, next to the Supabase database:
- `ticketx-redis`, a Key Value store: memory only, never evicts seat locks
- `ticketx-api`, from `Backend/Dockerfile`: runs the migrations, then starts (`RUN_MIGRATIONS=true`; leave Docker Command empty)
- `ticketx-web`, from `Frontend/Dockerfile`: forwards `/api` and `/socket.io` to the API's public URL. Free services can't receive private network traffic.

1. Render Dashboard > **New** > **Blueprint**, connect this GitHub repo.
2. Fill in the values it asks for:
   - `DATABASE_URL`: Supabase transaction pooler, port 6543
   - `DIRECT_URL`: Supabase session pooler, port 5432
   - `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`: test keys
   - `RAZORPAY_WEBHOOK_SECRET`: may stay empty, and then the webhook answers 503.
   - `TMDB_API_KEY`: movie search and posters on the admin pages (themoviedb.org > Settings > API). Empty: movie search answers 503.
   - `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: photo uploads (Supabase > Project Settings > API). Empty: uploads answer 503; TMDB pictures still work.

   Paste values without quotes: Render keeps them as part of the value.

   `JWT_ACCESS_SECRET` is generated for you.
3. When it's live, open `https://ticketx-web.onrender.com`. To manage shows, sign up there, run `npm run admin:grant -- <username>` (with `.env` pointing at Supabase), then log in again: the **Admin** link appears.
4. If Render chose different URLs, set `BACKEND_URL` on ticketx-web and `CORS_ORIGIN` on ticketx-api to match.

On the free plan:
- **Spin-down:** a service spins down after 15 minutes without traffic, and the first request after that takes about a minute.
- **Background loops:** while the API is asleep, its loops (expiry, reconcile, consistency) don't run. Holds that ran out are still refused at payment, and the loops catch up when it wakes.
- **Pushes to `main`:** each one redeploys the service whose folder changed.

## Scripts

| Script | Does |
|--------|------|
| `npm run dev` | Start with auto-reload |
| `npm run db:migrate -- --name <name>` | Create and apply a new migration (development) |
| `npm run db:deploy` | Apply existing migrations (Supabase / production) |
| `npm run db:seed` | Add demo data if the database is empty |
| `npm run db:reset` | Delete all payments, bookings, shows and seats, then re-seed (users are kept) |
| `npm run db:studio` | Browse data in Prisma Studio |
| `npm run race` | Race test: many users try to hold one seat at once (server must be running) |
| `npm run check:consistency` | Check the data for problems (report only; `-- --fix` repairs seats and seat locks). Exits 1 if anything needs a person |
| `npm run race:payments` | Payment race test: double payments, paying and cancelling at once (server must run with `PAYMENT_GATEWAY=simulated`) |
| `npm run admin:grant -- <username or email>` | Make a user an admin (`admin:revoke` takes it away). Uses `.env`'s database, so with the Supabase URLs it changes the live site |
| `npm run shows:photo -- <show id> <image file>` | Put a photo (JPEG, PNG or WebP, up to 5 MB) on a show, or `--remove` it. Needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `.env` |
| `npm run shows:movie -- <show id> "<movie title>" [--year 2014] [--pick 2]` | Link a show to a TMDB movie: poster, backdrop and description (the show keeps its own title), or `--remove` it. Needs `TMDB_API_KEY` in `.env`. Some Indian ISPs (e.g. Jio) block themoviedb.org; set your DNS to 1.1.1.1 or 8.8.8.8. TMDB's terms require a credit, which is on the About page |
| `npm run race:expiry` | Expiry race test: holds running out while money arrives, releases, retries and several servers at once (server must run with `PAYMENT_GATEWAY=simulated`) |

## Race test

```bash
npm run race                                  # 100 users, show 1, first available seat
npm run race -- --users 300 --seat E5         # more users, a specific seat
npm run race -- --url http://localhost:4000 --show 2
```

The script creates throwaway users directly in the database (emails end in
`@race.ticketx.local`) and signs their access tokens with `JWT_ACCESS_SECRET`.
Then it sends every hold request at the same moment and reports the responses and
latency. Afterwards it checks that the database holds exactly one active booking
for the seat. Finally it deletes the users and their bookings, so the seat is free again.

### Baseline: phase 2 (database only)

Supabase in Singapore (~170 ms per query), 10 database connections, warm server.

| Users | Winners | Rejected | p50 | p95 | Total | Throughput |
|------:|--------:|---------:|----:|----:|------:|-----------:|
| 100 | 1 | 99 | 14.9 s | 15.7 s | 15.7 s | 6.4 req/s |
| 300 | 1 | 299 | 41.7 s | 43.7 s | 43.9 s | 6.8 req/s |

**Correct every time:** the partial unique index lets exactly one booking through.

**Slow:** every request, including the 99% that lose, needs a database
connection for several round trips to Singapore, and only 10 connections are shared.
Throughput is fixed at about 6–7 requests per second, so latency grows in line
with the number of users. Phase 3 puts Redis in front, so losers are turned away
before the booking work.

### Phase 3: with Redis seat locks

Run on a **local** Postgres in Docker (not Supabase), with the same server and data,
Redis off and then on. Local queries take about 1 ms instead of ~170 ms, so these
numbers can't be compared with the Supabase baseline above, only with each other.

| Users | Redis | Winners | Rejected | p50 | p95 | Total | Throughput |
|------:|:-----:|--------:|---------:|----:|----:|------:|-----------:|
| 100 | off | 1 | 99 | 2.63 s | 2.69 s | 2.72 s | 36.8 req/s |
| 100 | on | 1 | 99 | 0.84 s | 0.93 s | 0.99 s | 101.1 req/s |
| 300 | off | 1 | 299 | 5.43 s | 5.69 s | 5.82 s | 51.6 req/s |
| 300 | on | 1 | 299 | 1.57 s | 1.78 s | 1.88 s | 159.5 req/s |

**Still correct:** exactly one winner and one active booking in every run.
**About 3 times faster** here. Against Supabase the gain should be larger, since
each database round trip saved is ~170 ms there, but that hasn't been measured yet.

## Payment race test

```bash
PAYMENT_GATEWAY=simulated npm run dev                # in one terminal: the server, no real money
npm run race:payments                                # 10 rounds of each scenario, show 1
npm run race:payments -- --rounds 30 --clicks 8      # more rounds, more clicks at once
npm run race:payments -- --jitter 0                  # release at exactly the same moment as paying
```

Like `npm run race`, it creates throwaway users in the database (emails end in
`@payrace.ticketx.local`) and removes them at the end with their bookings and
payments, putting their seats back on sale. Each scenario fires its requests at once:

| | Scenario | Must end with |
|-|----------|---------------|
| A | One payment, N clicks at once | All answer CONFIRMED; the gateway charged once |
| B | Two tabs: two payments for one booking, paid at once | One confirms, the other is refunded (`ALREADY_PAID_REFUNDED`) |
| C | Pay and release a hold at the same moment | Booking CANCELLED, money back or never taken |
| D | A paid booking cancelled N times while the payment is retried N times | CANCELLED, one charge, exactly one refund |
| E | C, while another user grabs the same seat | The other user gets the seat and pays; it's never in two bookings |

In C and E the release waits a random 0 to `--jitter` ms (default 700), so it lands before, during and after the payment. After every round the test checks the database against the gateway's ledger: a CONFIRMED booking keeps exactly one charge, every other booking keeps none, every charge and refund is recorded on its payment, no refund is still owed, and seats match their bookings.

**Result** (local Postgres and Redis, 50 to 100 rounds per run, 3 runs): no problems. In C, about half the rounds paid first and were then cancelled and refunded; the rest were released while charging, and the charge was refunded.

## Expiry race test

```bash
PAYMENT_GATEWAY=simulated npm run dev                # in one terminal: the server, no real money
npm run race:expiry                                  # 10 rounds of each scenario, show 1
npm run race:expiry -- --rounds 30 --jitter 1500     # more rounds, racers spread over 1.5 s
npm run race:expiry -- --jitter 0                    # everything at exactly the same moment
```

It uses the same `.env` as the server (and the same `HOLD_PAYMENT_GRACE_MS`). Holds
are made to run out by moving their `expires_at` into the past, so nothing waits
minutes. The script also plays extra servers: it runs the expiry sweep and the
payment reconciler itself, alongside the server's own loops, while customers'
requests go to the server. Throwaway users end in `@expiryrace.ticketx.local`
and are removed at the end, like the payment race test.

| | Scenario | Must end with |
|-|----------|---------------|
| F | Paid, but the reply was lost; the hold runs out past its grace. Then the customer retries, a sweep and a reconcile at once | CONFIRMED with one charge kept, or EXPIRED with the charge refunded and the seat free |
| G | A hold that ran out is swept and released at once, while another user grabs the seat | EXPIRED or CANCELLED; the other user gets the seat and pays; it's never in two bookings |
| H | Six holds in mixed states (unpaid, paid past grace, paid within grace, paid and still held); 3 sweeps, 2 reconcilers and the customers' retries at once | Each in a state allowed for it; paid within grace or still held always CONFIRMED |
| I | Paid with a lost reply a second before the hold ran out; the customer closed the tab. 3 sweeps at once, then the reconciler | Always CONFIRMED: the grace period keeps the sweeps away |
| J | An unpaid hold past its grace; the customer clicks Pay while 2 sweeps and a reconcile run | EXPIRED, never charged, the click answers `HOLD_EXPIRED` |

Every racer starts after a random 0 to `--jitter` ms (default 500). After each round the same money and seat checks as the payment race test run, and at the end no seat may be in two active bookings.

**Result** (local Postgres and Redis, 3 runs: jitter 500, 0 and 1500, server sweeping every 1 s and every 15 s): no problems, and `check:consistency` afterwards found nothing. In F, with the server's sweep every second most rounds ran out first and were refunded; with the normal 15 s sweep and 1.5 s jitter it was half confirmed, half refunded.
