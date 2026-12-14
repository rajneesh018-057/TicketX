/**
 * Socket.IO setup. Clients join one room per show and receive
 *   'seats:changed'  { showId, seatIds, status: 'HELD' | 'BOOKED' | 'AVAILABLE', at }
 *
 * The Redis adapter fans events out across every API instance, so a seat
 * booked through instance A is pushed to users connected to instance B.
 */
const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const { getPubSubClients } = require('../redis/client');
const config = require('../config');

let io = null;

const room = (showId) => `show:${showId}`;

function initRealtime(httpServer) {
  io = new Server(httpServer, { cors: { origin: config.corsOrigin } });
  const { pubClient, subClient } = getPubSubClients();
  io.adapter(createAdapter(pubClient, subClient));

  io.on('connection', (socket) => {
    socket.on('show:join', (showId) => {
      const id = Number(showId);
      if (Number.isInteger(id) && id > 0) socket.join(room(id));
    });
    socket.on('show:leave', (showId) => socket.leave(room(Number(showId))));
  });

  return io;
}

function emitSeatsChanged(showId, seatIds, status) {
  if (!io || !seatIds.length) return;
  io.to(room(showId)).emit('seats:changed', { showId, seatIds, status, at: Date.now() });
}

async function closeRealtime() {
  if (io) await new Promise((resolve) => io.close(() => resolve()));
}

module.exports = { initRealtime, emitSeatsChanged, closeRealtime };
