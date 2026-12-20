import { useState } from 'react'
import { ApiError } from '../api/client'
import type { Booking } from '../api/types'
import { authRequest } from '../auth/session'
import { formatCountdown } from '../lib/format'
import { useNow } from '../lib/useNow'
import { BookingDetails } from './BookingDetails'
import { BookingSeats } from './BookingSeats'
import { Button } from './Button'
import { FormError } from './form'
import { Ticket } from './Ticket'

type HoldTicketProps = {
  booking: Booking
  /** Also say which show the seats are for. */
  withShow?: boolean
  /** Called with the cancelled booking. */
  onReleased: (booking: Booking) => void
}

/** A PENDING booking: the held seats, the time left, and a way to let them go. */
export function HoldTicket({ booking, withShow = false, onReleased }: HoldTicketProps) {
  const timeLeft = new Date(booking.expiresAt).getTime() - useNow()
  const expired = timeLeft <= 0
  const [releasing, setReleasing] = useState(false)
  const [error, setError] = useState('')

  async function release() {
    setReleasing(true)
    setError('')
    try {
      const released = await authRequest<{ booking: Booking }>(`/api/bookings/${booking.id}/cancel`, { method: 'POST' })
      onReleased(released.booking)
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      setError(err.message)
      setReleasing(false)
    }
  }

  return (
    <Ticket
      tone="hold"
      stub={
        <>
          <span className="text-xl font-semibold sm:text-2xl">{formatCountdown(timeLeft)}</span>
          <span>{expired ? 'Time’s up' : 'left'}</span>
        </>
      }
    >
      {withShow ? (
        <BookingDetails booking={booking} />
      ) : (
        <>
          <h2 className="mb-1 text-lg font-semibold">
            {expired ? 'Your hold has run out' : 'These seats are on hold for you'}
          </h2>
          <BookingSeats booking={booking} />
        </>
      )}
      {expired && (
        <p className="mt-2">
          {withShow && 'Your hold has run out. '}Release the seats to choose again.
        </p>
      )}
      <div className="mt-4 grid justify-items-start gap-3">
        <Button onClick={release} pending={releasing}>
          {releasing ? 'Releasing seats…' : 'Release seats'}
        </Button>
        <FormError>{error}</FormError>
      </div>
    </Ticket>
  )
}
