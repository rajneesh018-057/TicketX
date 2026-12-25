import { io, type Socket } from 'socket.io-client'
import type { SeatStatus } from '../api/types'

// Same address as the API. Empty in development: the Vite server forwards
// /socket.io to the backend (see vite.config.ts).
const BASE_URL: string = import.meta.env.VITE_API_URL ?? ''

export type SeatsChanged = { showId: number; seatIds: number[]; status: SeatStatus }
type JoinReply = { ok: true; showId: number } | { ok: false; error: string }

type ServerEvents = {
  'seats:changed': (change: SeatsChanged) => void
  'seats:resync': () => void
  /** An admin cancelled the show: reload it. */
  'show:cancelled': (event: { showId: number }) => void
}
type ClientEvents = {
  'show:join': (showId: number, ack: (reply: JoinReply) => void) => void
  'show:leave': (showId: number, ack?: (reply: { ok: true }) => void) => void
}
export type LiveSocket = Socket<ServerEvents, ClientEvents>

let socket: LiveSocket | null = null
let users = 0
let closeTimer: ReturnType<typeof setTimeout> | undefined

/**
 * One connection for the whole app, opened while some page needs it.
 * Call releaseSocket() once for each acquireSocket().
 */
export function acquireSocket(): LiveSocket {
  clearTimeout(closeTimer)
  users++
  socket ??= io(BASE_URL || undefined, { autoConnect: false })
  if (socket.disconnected) socket.connect()
  return socket
}

/** Closes the connection a moment after the last page lets go of it, so moving between shows keeps it open. */
export function releaseSocket() {
  users--
  if (users > 0) return
  closeTimer = setTimeout(() => {
    if (users === 0) socket?.disconnect()
  }, 2_000)
}
