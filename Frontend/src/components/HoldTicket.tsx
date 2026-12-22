import { useState } from 'react'
import { ApiError } from '../api/client'
import type { Booking } from '../api/types'
import { authRequest, useSession } from '../auth/session'
import { formatCountdown, formatMoney } from '../lib/format'
import { payWithRazorpay } from '../payments/razorpay'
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
  /** Called with the booking once it is paid for (CONFIRMED). */
  onPaid: (booking: Booking) => void
  /**
   * Called when paying showed the hold is gone: released elsewhere (any money
   * taken was refunded) or paid in another tab. Gets the booking as it is now.
   */
  onClosed: (booking: Booking, message: string) => void
}

/** A PENDING booking: the held seats, the time left, and a way to pay or let them go. */
// Errors from paying that mean this hold can't be paid any more.
const HOLD_GONE = new Set(['BOOKING_RELEASED_REFUNDED', 'ALREADY_PAID_REFUNDED', 'BOOKING_NOT_PAYABLE', 'ALREADY_PAID'])

export function HoldTicket({ booking, withShow = false, onReleased, onPaid, onClosed }: HoldTicketProps) {
  const timeLeft = new Date(booking.expiresAt).getTime() - useNow()
  const expired = timeLeft <= 0
  const [releasing, setReleasing] = useState(false)
  const [paying, setPaying] = useState(false)
  const [error, setError] = useState('')
  const session = useSession()
  const busy = releasing || paying

  async function pay() {
    setPaying(true)
    setError('')
    try {
      const outcome = await payWithRazorpay(booking, {
        email: session.status === 'user' ? session.user.email : undefined,
        onFailedAttempt: setError,
      })
      if (outcome.status === 'paid') return onPaid(outcome.booking)
      setPaying(false)
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      if (HOLD_GONE.has(err.code)) {
        const now = await authRequest<{ booking: Booking }>(`/api/bookings/${booking.id}`).catch(() => null)
        if (now) return onClosed(now.booking, err.message)
      }
      setError(err.message)
      setPaying(false)
    }
  }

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
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          {!expired && (
            <Button onClick={busy ? undefined : pay} pending={paying}>
              {paying ? 'Paying…' : `Pay ${formatMoney(booking.amountMinor, booking.currency)}`}
            </Button>
          )}
          <button
            type="button"
            onClick={busy ? undefined : release}
            aria-disabled={busy}
            className="cursor-pointer font-medium text-cobalt underline aria-disabled:cursor-default aria-disabled:opacity-60"
          >
            {releasing ? 'Releasing seats…' : 'Release seats'}
          </button>
        </div>
        <FormError>{error}</FormError>
      </div>
    </Ticket>
  )
}
