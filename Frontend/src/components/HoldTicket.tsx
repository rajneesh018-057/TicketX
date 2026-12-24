import { useRef, useState } from 'react'
import { ApiError } from '../api/client'
import type { Booking } from '../api/types'
import { authRequest, useSession } from '../auth/session'
import { formatCountdown, formatMoney } from '../lib/format'
import { payWithRazorpay } from '../payments/razorpay'
import { startPayment, type TestCheckout as TestCheckoutData } from '../payments/start'
import { payWithTestToken } from '../payments/testGateway'
import { useNow } from '../lib/useNow'
import { BookingDetails } from './BookingDetails'
import { BookingSeats } from './BookingSeats'
import { Button } from './Button'
import { FormError } from './form'
import { TestCheckout } from './TestCheckout'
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
const HOLD_GONE = new Set(['BOOKING_RELEASED_REFUNDED', 'ALREADY_PAID_REFUNDED', 'BOOKING_NOT_PAYABLE', 'ALREADY_PAID', 'HOLD_EXPIRED', 'PAYMENT_ABANDONED'])

export function HoldTicket({ booking, withShow = false, onReleased, onPaid, onClosed }: HoldTicketProps) {
  const timeLeft = new Date(booking.expiresAt).getTime() - useNow()
  const expired = timeLeft <= 0
  const [releasing, setReleasing] = useState(false)
  const [paying, setPaying] = useState(false)
  const [error, setError] = useState('')
  // Set when the server uses the simulated gateway: its test payment form is open.
  const [testCheckout, setTestCheckout] = useState<TestCheckoutData | null>(null)
  const payRef = useRef<HTMLButtonElement>(null)
  const session = useSession()
  const busy = releasing || paying

  /** Runs a payment step. It resolves with the paid booking, or null if nothing was paid yet. */
  async function attempt(step: () => Promise<Booking | null>) {
    setPaying(true)
    setError('')
    try {
      const paid = await step()
      if (paid) return onPaid(paid)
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

  const pay = () =>
    attempt(async () => {
      const { checkout } = await startPayment(booking.id)
      if (checkout.provider === 'simulated') {
        setTestCheckout(checkout)
        return null
      }
      const outcome = await payWithRazorpay(booking, checkout, {
        email: session.status === 'user' ? session.user.email : undefined,
        onFailedAttempt: setError,
      })
      return outcome.status === 'paid' ? outcome.booking : null
    })

  const payTest = (token: string) => attempt(() => payWithTestToken(booking, token))

  function closeTest() {
    setTestCheckout(null)
    setError('')
    // Put the keyboard focus back on the Pay button.
    requestAnimationFrame(() => payRef.current?.focus())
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
          {withShow && 'Your hold has run out. '}The seats are being released so others can book them.
        </p>
      )}
      <div className="mt-4 grid justify-items-start gap-3">
        {testCheckout && !expired && (
          <TestCheckout checkout={testCheckout} pending={paying} onPay={payTest} onClose={closeTest} />
        )}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          {!expired && !testCheckout && (
            <Button ref={payRef} onClick={busy ? undefined : pay} pending={paying}>
              {paying ? 'Paying…' : `Pay ${formatMoney(booking.amountMinor, booking.currency)}`}
            </Button>
          )}
          <button
            type="button"
            onClick={busy ? undefined : release}
            aria-disabled={busy}
            className="cursor-pointer font-medium text-cobalt underline aria-disabled:cursor-default aria-disabled:opacity-60"
          >
            {releasing ? 'Releasing seats…' : expired && !withShow ? 'Choose seats again' : 'Release seats'}
          </button>
        </div>
        <FormError>{error}</FormError>
      </div>
    </Ticket>
  )
}
