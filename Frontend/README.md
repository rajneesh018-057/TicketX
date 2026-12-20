# TicketX frontend

React 19, TypeScript, Vite, Tailwind CSS 4 and React Router 8.

```bash
npm install
npm run dev       # http://localhost:5173 (the backend must run on port 4000)
npm run build     # type-check and build into dist/
npm run lint
```

In development, Vite forwards `/api` and `/health` to `http://localhost:4000`
(see `vite.config.ts`; set `BACKEND_URL` to use another backend), so the browser only talks to one address. If the API is
hosted elsewhere in production, set `VITE_API_URL` at build time.

| Path | What's in it |
|------|--------------|
| `src/router.tsx` | All routes |
| `src/pages/` | One component per page |
| `src/auth/session.ts` | Who is logged in: log in, sign up, log out, restore after a reload. `authRequest()` is `request()` for logged-in users |
| `src/auth/guards.tsx` | Routes only for logged-in users, or only for guests |
| `src/components/` | Shared pieces: `Layout`, `AccountMenu`, `Ticket`, `PageTitle` (heading and tab title), `Loading`, `Button`, `SeatGrid` (the seat map), `HoldTicket` (a hold with its countdown), `BookingDetails`, form fields and `useForm`, `ApiStatus` (dev only) |
| `src/api/client.ts` | `request()`, which every API call goes through; throws `ApiError` |
| `src/api/useApi.ts` | `useApi(path)`: loads data for a page, with error, reload and `setData` |
| `src/api/types.ts` | Types of the backend's responses |
| `src/lib/format.ts` | Dates, prices and countdowns as text |
| `src/lib/useNow.ts` | A clock that ticks every second, for countdowns |
| `src/index.css` | Design tokens (colours, fonts) and the ticket shape |
