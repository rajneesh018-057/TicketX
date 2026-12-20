import type { Booking } from '../api/types'
import { formatMoney } from '../lib/format'

/** "C4, C5 · ₹500" */
export function BookingSeats({ booking }: { booking: Booking }) {
  return (
    <p className="font-mono text-sm">
      {booking.seats.map((seat) => seat.label).join(', ')} · {formatMoney(booking.amountMinor, booking.currency)}
    </p>
  )
}
