<div align="center">

# TicketX

**Real-time movie ticket booking that never sells the same seat twice.**

Live seat maps · Redis seat locks · Razorpay payments and refunds · Admin dashboard

[**Live demo**](https://ticketx-web.onrender.com) · [Technical notes](docs/technical-notes.md)

![Node.js](https://img.shields.io/badge/Node.js-20+-339933?logo=nodedotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-DC382D?logo=redis&logoColor=white)
![Socket.IO](https://img.shields.io/badge/Socket.IO-010101?logo=socketdotio&logoColor=white)

</div>

![Two browser windows on the same show. In window 1 Asha picks seats D5 and D6 and holds them; in window 2 they turn to "on hold" at once. Asha pays, and in window 2 they turn grey: booked.](docs/demo.gif)

> The demo runs in test mode, so no real money is taken. The free server may take a minute to wake up.

## Features

- **Live seat map.** Seats held or booked by someone else change on every open screen at once, over Socket.IO.
- **Seat holds.** Picked seats are held for 5 minutes while you pay, with a countdown. Holds that run out are released automatically.
- **Payments.** Razorpay Checkout with signature checks, safe retries (`Idempotency-Key`), and automatic refunds when money arrives for a booking that can no longer be confirmed.
- **Cancellations and refunds.** Customers can cancel before the show; refunds are retried until they go through.
- **Admin dashboard.** Create, edit and cancel shows, see sales, pick posters from TMDB or upload photos. Cancelling a show refunds every booking and updates customers' screens live.
- **Self-checking.** Background jobs settle payments whose reply was lost, retry refunds, and check the data for problems.
- **Secure accounts.** argon2id passwords, short-lived JWT access tokens and rotating refresh cookies with reuse detection.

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

## Performance

`npm run race` sends every hold request for one seat at the same moment, then checks that exactly one booking won. Local Postgres and Redis, with Redis seat locks off and then on:

| Users at once | Redis locks | Winners | p50 | p95 | Throughput |
|--------------:|:-----------:|--------:|----:|----:|-----------:|
| 100 | off | 1 | 2.63 s | 2.69 s | 36.8 req/s |
| 100 | on | **1** | **0.84 s** | **0.93 s** | **101.1 req/s** |
| 300 | off | 1 | 5.43 s | 5.69 s | 51.6 req/s |
| 300 | on | **1** | **1.57 s** | **1.78 s** | **159.5 req/s** |

Exactly one winner in every run, and about 3 times faster with Redis. Separate race tests for payments, cancellations and expiry (10 scenarios) found no money lost or taken twice and no seat ever in two bookings.

## Tech stack

- **Backend:** Node.js 20+, Express 5, Prisma 7 (`@prisma/adapter-pg`), PostgreSQL on Supabase, Redis 7 (ioredis), Socket.IO with a Redis adapter, Razorpay; argon2id passwords, JWT access tokens and rotating refresh cookies
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS 4, React Router, Socket.IO client
- **Admin extras:** TMDB for movie posters, Supabase Storage for uploaded photos
- **Running it:** Docker (nginx serves the frontend), deployed on Render from `render.yaml`

## Getting started

**Prerequisites:** Node.js 20+, Docker (for Redis) and a PostgreSQL database (a free [Supabase](https://supabase.com) project works).

```bash
# 1. Redis
docker compose up -d                # Redis on localhost:6381

# 2. Backend
cd Backend
npm install
cp .env.example .env                # fill in the values below
npm run db:deploy                   # apply migrations
npm run db:seed                     # two demo shows
npm run dev                         # http://localhost:4000

# 3. Frontend (second terminal)
cd Frontend
npm install
npm run dev                         # http://localhost:5173
```

### Environment variables

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | Postgres connection used by the API (Supabase transaction pooler, port 6543) |
| `DIRECT_URL` | Direct connection used for migrations (Supabase session pooler, port 5432) |
| `JWT_ACCESS_SECRET` | Signs access tokens |
| `REDIS_URL` | Redis for seat locks and live updates (optional: without it, booking is still correct, just slower) |
| `PAYMENT_GATEWAY` | `razorpay`, or `simulated` for local testing without keys |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Razorpay test keys |
| `TMDB_API_KEY` | Movie search and posters on the admin pages (optional) |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Photo uploads to Supabase Storage (optional) |

See [`Backend/.env.example`](Backend/.env.example) for every setting. To manage shows, sign up, then run `npm run admin:grant -- <username>` and log in again.

## Testing

| Command | What it checks |
|---------|----------------|
| `npm run race` | Hundreds of users hold the same seat at once: exactly one wins |
| `npm run race:payments` | Double payments, and paying and cancelling at the same moment |
| `npm run race:expiry` | Holds running out while money arrives, across several servers |
| `npm run check:consistency` | Seats, bookings, payments and Redis locks all agree |

Run them from `Backend` with the server running (`race:payments` and `race:expiry` need `PAYMENT_GATEWAY=simulated`). Frontend: `npm run lint` and `npx tsc -b`.

## Deployment

The app runs in Docker: the API from `Backend/Dockerfile` (runs migrations on start), and the frontend from `Frontend/Dockerfile` (nginx serves the app and forwards `/api` and `/socket.io` to the API).

[`render.yaml`](render.yaml) is a Render Blueprint that creates the API, the web app and a Redis store in one step. In Render: **New → Blueprint**, connect this repository, and fill in the environment variables above.

## Project structure

```
ticketX/
├── Backend/
│   ├── src/            # Express routes, services, Redis locks, Socket.IO, payments
│   ├── prisma/         # schema, migrations, seed data
│   ├── scripts/        # admin, consistency check and maintenance scripts
│   ├── loadtest/       # race tests
│   └── server.js       # API server and background jobs
├── Frontend/
│   └── src/            # React pages, components, API client, live seat hooks
├── docs/               # demo GIF and technical notes
├── docker-compose.yml  # local Redis
└── render.yaml         # Render deployment
```

For the API reference, realtime events, auth, payment and refund flows, and full race-test results, see [docs/technical-notes.md](docs/technical-notes.md).

## Credits

Movie posters and descriptions come from [TMDB](https://www.themoviedb.org). This product uses the TMDB API but is not endorsed or certified by TMDB.
