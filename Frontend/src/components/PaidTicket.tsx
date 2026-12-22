import { type ReactNode, useRef, useState } from 'react'
import { ApiError } from '../api/client'
import type { Booking } from '../api/types'
import { authRequest } from '../auth/session'
import { formatDateTime, formatMoney } from '../lib/format'
import { useNow } from '../lib/useNow'
import { BookingDetails } from './BookingDetails'
import { Button } from './Button'
import { FormError } from './form'
import { Ticket } from './Ticket'

type PaidTicketProps = {
  booking: Booking
  /** What goes on the stub. */
  stub: ReactNode
  /** Called with the cancelled booking (its refund is in booking.refunds). */
  onCancelled: (booking: Booking) => void
}

const linkButton =
  'cursor-pointer font-medium text-cobalt underline aria-disabled:cursor-default aria-disabled:opacity-60'

/** A CONFIRMED booking, with a way to cancel it for a full refund while that's still allowed. */
export function PaidTicket({ booking, stub, onCancelled }: PaidTicketProps) {
  const now = useNow()
  const [asking, setAsking] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [error, setError] = useState('')
  const startRef = useRef<HTMLButtonElement>(null)
  const amount = formatMoney(booking.amountMinor, booking.currency)
  const cancelBy = booking.cancelBy
  const canCancel = cancelBy !== null && now < new Date(cancelBy).getTime()

  async function cancel() {
    setCancelling(true)
    setError('')
    try {
      const cancelled = await authRequest<{ booking: Booking }>(`/api/bookings/${booking.id}/cancel`, { method: 'POST' })
      onCancelled(cancelled.booking)
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      setError(err.message)
      setCancelling(false)
    }
  }

  function keep() {
    setAsking(false)
    setError('')
    // Put the keyboard focus back where it was before the question.
    requestAnimationFrame(() => startRef.current?.focus())
  }

  return (
    <Ticket stub={stub}>
      <BookingDetails booking={booking} />
      <div className="mt-4 grid justify-items-start gap-3">
        {!canCancel ? (
          <p className="text-sm text-ink-soft">This booking can no longer be cancelled.</p>
        ) : asking ? (
          <div role="group" aria-label="Cancel this booking?" className="grid justify-items-start gap-3">
            <p>
              Cancel this booking? {booking.seats.map((seat) => seat.label).join(', ')} will be released and {amount}{' '}
              refunded to how you paid.
            </p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <Button onClick={cancel} pending={cancelling} autoFocus>
                {cancelling ? 'Cancelling…' : `Cancel and refund ${amount}`}
              </Button>
              <button type="button" onClick={cancelling ? undefined : keep} aria-disabled={cancelling} className={linkButton}>
                Keep booking
              </button>
            </div>
          </div>
        ) : (
          <p className="text-sm">
            <span className="text-ink-soft">Free cancellation until {formatDateTime(cancelBy)}.</span>{' '}
            <button ref={startRef} type="button" onClick={() => setAsking(true)} className={linkButton}>
              Cancel booking
            </button>
          </p>
        )}
        <FormError>{error}</FormError>
      </div>
    </Ticket>
  )
}
