import { Link } from 'react-router'
import type { Booking } from '../api/types'
import { formatDateTime } from '../lib/format'
import { BookingSeats } from './BookingSeats'

/** What a booking is for: the show, when and where, and the seats. */
export function BookingDetails({ booking }: { booking: Booking }) {
  const { show } = booking
  return (
    <>
      <h3 className="font-display text-3xl leading-tight font-bold text-balance">
        <Link to={`/shows/${show.id}`} className="hover:text-cobalt hover:underline">
          {show.title}
        </Link>
      </h3>
      <p className="mt-1">{show.venue}</p>
      <time dateTime={show.startsAt} className="block font-mono text-sm text-ink-soft">
        {formatDateTime(show.startsAt)}
      </time>
      <div className="mt-3">
        <BookingSeats booking={booking} />
      </div>
    </>
  )
}
