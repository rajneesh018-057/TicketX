// Shapes of the backend's JSON responses. Keep in sync with Backend/src/services.
// Dates arrive as ISO strings. Money is in minor units (paise).

export type User = {
  id: string
  email: string
  username: string
  /** ADMIN can manage shows. The server checks it again on every admin request. */
  role: 'USER' | 'ADMIN'
  createdAt: string
}

export type Session = {
  user: User
  accessToken: string
}

export type Show = {
  id: number
  title: string
  venue: string
  startsAt: string
  priceMinor: number
  currency: string
  /** The wide picture: an uploaded photo or a movie's backdrop. Null if none. */
  imageUrl: string | null
  /** For movies (from TMDB): the portrait poster and an overview. */
  posterUrl: string | null
  description: string | null
}

/** A show page's show: also says whether an admin cancelled it (then it can't be booked). */
export type ShowDetails = Show & {
  cancelledAt: string | null
  cancelReason: string | null
}

export type ShowListItem = Show & {
  availableSeats: number
}

export type SeatStatus = 'AVAILABLE' | 'HELD' | 'BOOKED'

export type Seat = {
  id: number
  label: string
  row: string
  number: number
  status: SeatStatus
}

export type SeatMap = {
  show: ShowDetails
  summary: { available: number; held: number; booked: number; total: number }
  seats: Seat[]
}

/** EXPIRED: the hold ran out without being paid, and its seats were released automatically. */
export type BookingStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED'

export type Booking = {
  id: string
  status: BookingStatus
  holdExpired: boolean
  amountMinor: number
  currency: string
  expiresAt: string
  createdAt: string
  show: Pick<ShowDetails, 'id' | 'title' | 'venue' | 'startsAt' | 'cancelledAt'>
  seats: Pick<Seat, 'id' | 'label'>[]
  /** A paid booking can be cancelled for a full refund until this time. */
  cancelBy: string | null
  refunds: Refund[]
}

export type Refund = {
  /** PENDING: owed and being sent to Razorpay. ISSUED: Razorpay accepted it. */
  status: 'PENDING' | 'ISSUED'
  reason: 'CUSTOMER_CANCELLED' | 'BOOKING_RELEASED' | 'DUPLICATE_PAYMENT' | 'SHOW_CANCELLED'
  amountMinor: number
  currency: string
  refundedAt: string | null
}

export type Health = {
  ok: boolean
  db: 'up' | 'down'
  redis: 'up' | 'down'
}
