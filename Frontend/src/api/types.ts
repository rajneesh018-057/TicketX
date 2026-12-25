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

// ---- Admin (phase 7) ----------------------------------------------------------

export type ShowSales = {
  totalSeats: number
  bookedSeats: number
  heldSeats: number
  availableSeats: number
  confirmedBookings: number
  /** Paid bookings still standing, in paise. */
  revenueMinor: number
  /** Paid back or being paid back, in paise. */
  refundedMinor: number
  /** Refunds owed but not yet accepted by the gateway. */
  refundsPending: number
}

/** A show as admins see it: every column, whether it is over, and its sales. */
export type AdminShow = ShowDetails & {
  tmdbId: number | null
  createdAt: string
  past: boolean
  sales: ShowSales
}

/** The fields a show is created or edited with. */
export type ShowInput = {
  title: string
  venue: string
  startsAt: string
  priceMinor: number
  imageUrl: string | null
  posterUrl: string | null
  description: string | null
  tmdbId: number | null
}

export type CancelResult = {
  show: AdminShow
  cancel: { alreadyCancelled: boolean; holdsReleased: number; bookingsCancelled: number; refundsStarted: number }
}

/** A movie from TMDB, through /api/admin/movies. */
export type Movie = {
  tmdbId: number
  title: string
  year: number | null
  overview: string | null
  posterUrl: string | null
  backdropUrl: string | null
}
