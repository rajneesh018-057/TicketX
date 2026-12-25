/**
 * Live updates over Socket.IO (phase 4).
 *
 * Each show has a room, "show:<id>". A browser on a show's seat map joins
 * that room and is told when seats there change. Watching seats is public,
 * like GET /api/shows/:id/seats, so no login is needed to connect.
 *
 * Client -> server (each takes an acknowledgement callback):
 *   "show:join"  showId   -> { ok: true, showId } or { ok: false, error }
 *   "show:leave" showId   -> { ok: true }
 * A socket watches at most one show: joining a show leaves the previous one.
 *
 * Server -> client:
 *   "seats:changed" { showId, seatIds: [1, 2], status: "HELD" | "AVAILABLE" }
 * Sent to the show's room right after the database change commits. It says
 * nothing about who holds the seats. On reconnect a client should reload the
 * seat map, since it may have missed changes while it was away.
 *   "seats:resync" (no data)
 * Sent after a Redis outage: changes made on other servers may have been
 * missed, so reload the seat map. See realtime/redisAdapter.js.
 */
const { Server } = require('socket.io');
const config = require('../config');
const { useRedisAdapter } = require('./redisAdapter');

let io = null;
let closeAdapter = null;

const showRoom = (showId) => `show:${showId}`;

/** A show id from the client, or null if it isn't a positive integer. */
function parseShowId(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Calls the client's acknowledgement if it sent one. */
function reply(ack, payload) {
  if (typeof ack === 'function') ack(payload);
}

function onConnection(socket) {
  socket.on('show:join', async (rawShowId, ack) => {
    const showId = parseShowId(rawShowId);
    if (showId === null) return reply(ack, { ok: false, error: 'showId must be a positive integer' });

    const room = showRoom(showId);
    for (const r of socket.rooms) {
      if (r !== socket.id && r !== room) socket.leave(r);
    }
    await socket.join(room);
    reply(ack, { ok: true, showId });
  });

  socket.on('show:leave', async (rawShowId, ack) => {
    const showId = parseShowId(rawShowId);
    if (showId !== null) await socket.leave(showRoom(showId));
    reply(ack, { ok: true });
  });
}

/** Attaches Socket.IO to the HTTP server. Call once, from server.js. */
function initRealtime(httpServer) {
  if (io) throw new Error('initRealtime was already called');
  io = new Server(httpServer, {
    cors: { origin: config.corsOrigins, credentials: true },
    serveClient: false, // the frontend bundles socket.io-client itself
    maxHttpBufferSize: 10_000, // clients only send show ids
  });
  // Broadcasts reach browsers on every backend process, not just this one.
  closeAdapter = useRedisAdapter(io);
  io.on('connection', onConnection);
  return io;
}

/** Disconnects every client and closes the HTTP server too. */
async function closeRealtime() {
  if (!io) return;
  const closing = io;
  io = null;
  await new Promise((resolve) => closing.close(() => resolve()));
  await closeAdapter();
  closeAdapter = null;
}

const SEAT_STATUSES = new Set(['AVAILABLE', 'HELD', 'BOOKED']);

/**
 * Tells everyone watching the show that these seats now have this status.
 * A failed send is logged, not thrown: it must not fail the booking that caused it.
 * Does nothing when Socket.IO isn't running (scripts, tests).
 */
function broadcastSeats(showId, seatIds, status) {
  if (!io || !seatIds.length) return;
  if (!SEAT_STATUSES.has(status)) throw new Error(`unknown seat status ${status}`);
  try {
    io.to(showRoom(showId)).emit('seats:changed', { showId, seatIds, status });
  } catch (err) {
    console.error('[realtime] broadcast failed:', err.message);
  }
}

/** Tells everyone watching the show that it was cancelled (they reload it). Never throws. */
function broadcastShowCancelled(showId) {
  if (!io) return;
  try {
    io.to(showRoom(showId)).emit('show:cancelled', { showId });
  } catch (err) {
    console.error('[realtime] broadcast failed:', err.message);
  }
}

/** How many browsers are connected (all shows). */
const connectedClients = () => (io ? io.engine.clientsCount : 0);

module.exports = { initRealtime, closeRealtime, broadcastSeats, broadcastShowCancelled, connectedClients, showRoom, getIO: () => io };
