import { useCallback, useEffect, useRef, useState } from 'react'
import type { Seat, SeatStatus } from '../api/types'
import { acquireSocket, releaseSocket, type SeatsChanged } from './socket'

export type LiveStatus = 'connecting' | 'live' | 'offline'

/** A seat change from the server, stamped with when it arrived (performance.now()). */
export type SeatChange = { at: number; seatIds: number[]; status: SeatStatus }

/**
 * Follows a show's seats as they change.
 *
 * `onStale` is called whenever the seat map may be out of date and should be
 * reloaded: after every (re)join, since changes made while not connected are
 * not resent, when the server asks for it after a Redis outage, and when the
 * show is cancelled.
 *
 * `changes` are the updates received so far. Apply the ones that arrived after
 * the seat map's request started (applySeatChanges); call forget() with that
 * time once a map has loaded, to drop the ones it already includes.
 */
export function useLiveSeats(showId: number | null, onStale: () => void) {
  const [status, setStatus] = useState<LiveStatus>('connecting')
  const [changes, setChanges] = useState<SeatChange[]>([])
  const staleRef = useRef(onStale)
  useEffect(() => {
    staleRef.current = onStale
  })

  useEffect(() => {
    if (showId === null) return
    const socket = acquireSocket()
    let active = true

    const join = () => {
      socket.timeout(5_000).emit('show:join', showId, (err, reply) => {
        if (!active) return
        if (err || !reply.ok) return setStatus('offline')
        setStatus('live')
        staleRef.current()
      })
    }
    const onChanged = (change: SeatsChanged) => {
      if (change.showId !== showId) return
      const arrived = { at: performance.now(), seatIds: change.seatIds, status: change.status }
      setChanges((list) => [...list, arrived])
    }
    const onOffline = () => setStatus('offline')
    const onResync = () => staleRef.current()
    const onCancelled = (event: { showId: number }) => {
      if (event.showId === showId) staleRef.current()
    }

    socket.on('connect', join)
    socket.on('disconnect', onOffline)
    socket.on('connect_error', onOffline)
    socket.on('seats:changed', onChanged)
    socket.on('seats:resync', onResync)
    socket.on('show:cancelled', onCancelled)
    if (socket.connected) join()

    return () => {
      active = false
      socket.off('connect', join)
      socket.off('disconnect', onOffline)
      socket.off('connect_error', onOffline)
      socket.off('seats:changed', onChanged)
      socket.off('seats:resync', onResync)
      socket.off('show:cancelled', onCancelled)
      if (socket.connected) socket.emit('show:leave', showId)
      releaseSocket()
      setStatus('connecting')
      setChanges([])
    }
  }, [showId])

  const forget = useCallback((upTo: number) => {
    setChanges((list) => (list.some((c) => c.at <= upTo) ? list.filter((c) => c.at > upTo) : list))
  }, [])

  return { status, changes, forget }
}

/**
 * The seats with the changes that arrived after `since` applied, in order.
 * Changes that arrived earlier are already part of a map requested at `since`.
 */
export function applySeatChanges(seats: Seat[], changes: SeatChange[], since: number): Seat[] {
  const latest = new Map<number, SeatStatus>()
  for (const change of changes) {
    if (change.at <= since) continue
    for (const id of change.seatIds) latest.set(id, change.status)
  }
  if (latest.size === 0) return seats
  return seats.map((seat) => {
    const status = latest.get(seat.id)
    return status && status !== seat.status ? { ...seat, status } : seat
  })
}
