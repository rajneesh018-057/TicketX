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
 */
const { Server } = require('socket.io');
const config = require('../config');

let io = null;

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
  io.on('connection', onConnection);
  return io;
}

/** Disconnects every client and closes the HTTP server too. */
function closeRealtime() {
  return new Promise((resolve) => {
    if (!io) return resolve();
    io.close(() => resolve());
    io = null;
  });
}

/** How many browsers are connected (all shows). */
const connectedClients = () => (io ? io.engine.clientsCount : 0);

module.exports = { initRealtime, closeRealtime, connectedClients, showRoom, getIO: () => io };
