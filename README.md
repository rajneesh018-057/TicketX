# TicketX

A high-concurrency ticket booking system (BookMyShow-style), built phase by phase.

| Phase | Status | What it adds |
|-------|--------|--------------|
| 1 Base                 | ✅ done | Express API, Prisma + Supabase Postgres, shows and seat map (read-only) |
| Auth                   | ✅ done | Register / login with email or username, JWT access + rotating refresh tokens |
| 2 Booking (DB only)    | 🔄 5/6   | Hold seats; the database prevents double booking |
| 3 Redis seat locks     |         | Atomic Redis locks, race test with many concurrent users |
| 4 WebSockets           |         | Live seat updates with Socket.IO |
| 5 Payments             |         | Simulated gateway, idempotency keys, refunds |
| 6 Expiry + consistency |         | Unpaid holds released, refunds when a payment fails mid-way |

`_later/` holds a full reference version of every phase. It is not used by the app.

## Stack

Node.js 20+, Express 5, Prisma 7 (with `@prisma/adapter-pg`), PostgreSQL on Supabase.

## Setup

```bash
cd Backend
npm install                 # also generates the Prisma client
cp .env.example .env        # then fill in your Supabase connection strings
npm run db:deploy           # apply migrations
npm run db:seed             # two demo shows, 96 seats each
npm run dev                 # http://localhost:4000
```

### Supabase connection strings

In Supabase: **Connect** (top bar) → **ORMs** → **Prisma**.

- `DATABASE_URL`: transaction pooler, port **6543**. The API server uses it.
- `DIRECT_URL`: session pooler, port **5432**. Prisma migrations use it, and they don't work through the 6543 pooler.

## API

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/health` | - | Server and database status |
| POST | `/api/auth/register` | - | `{ email, username, password }` → user + access token, sets refresh cookie |
| POST | `/api/auth/login` | - | `{ login, password }`, where `login` is an email or a username |
| POST | `/api/auth/refresh` | cookie | New access token; rotates the refresh cookie |
| POST | `/api/auth/logout` | cookie | Revokes the refresh token, clears the cookie |
| GET | `/api/auth/me` | Bearer | The logged-in user |
| GET | `/api/shows` | - | Upcoming shows with available seat counts |
| GET | `/api/shows/:showId/seats` | - | Seat map: each seat `AVAILABLE`, `HELD` or `BOOKED`, plus a summary of counts |
| POST | `/api/shows/:showId/holds` | Bearer | `{ seatIds: [..] }` → PENDING booking holding the seats for 5 min (max 10 seats, one hold per show per user) |
| GET | `/api/bookings` | Bearer | Your bookings, newest first (latest 50). Optional `?status=PENDING\|CONFIRMED\|CANCELLED` |
| GET | `/api/bookings/:bookingId` | Bearer | One of your bookings (someone else's returns 404) |
| POST | `/api/bookings/:bookingId/cancel` | Bearer | Releases a pending hold (also expired ones). Safe to repeat |

### How auth works

- Passwords are hashed with **argon2id**. Emails and usernames are stored lowercase, so they're unique regardless of case.
- **Access token:** a JWT (HS256) valid for 15 minutes. Send it as `Authorization: Bearer <token>`.
- **Refresh token:** a random 32-byte value valid for 7 days, kept in an httpOnly cookie (`ticketx_rt`, path `/api/auth`). Only its SHA-256 hash is stored.
- **Rotation:** every refresh revokes the old token. If a revoked token is used again, it's treated as stolen and **all sessions of that user are revoked**.
- **Login errors** are identical for an unknown user and a wrong password, so they don't reveal which accounts exist. Failed logins are limited to 10 per 15 minutes per IP.
- **Supabase lock-down:** Row Level Security is on for every table, with no policies. Supabase's public REST API can't read anything; the backend connects as the table owner, so RLS doesn't affect it.

Errors always look like `{ "error": { "code": "NOT_FOUND", "message": "..." } }`.

## Scripts

| Script | Does |
|--------|------|
| `npm run dev` | Start with auto-reload |
| `npm run db:migrate -- --name <name>` | Create and apply a new migration (development) |
| `npm run db:deploy` | Apply existing migrations (Supabase / production) |
| `npm run db:seed` | Add demo data if the database is empty |
| `npm run db:reset` | Delete all shows and seats, then re-seed |
| `npm run db:studio` | Browse data in Prisma Studio |
