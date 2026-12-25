import { type ReactNode, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { Booking } from '../api/types'
import { useApi } from '../api/useApi'
import { authRequest } from '../auth/session'
import { BookingDetails } from '../components/BookingDetails'
import { HoldTicket } from '../components/HoldTicket'
import { LoadError } from '../components/LoadError'
import { Loading } from '../components/Loading'
import { PageTitle } from '../components/PageTitle'
import { PaidTicket } from '../components/PaidTicket'
import { RefundNote } from '../components/RefundNote'
import { formatMoney } from '../lib/format'
import { Ticket } from '../components/Ticket'

export function BookingsPage() {
  const { data, error, reload, setData } = useApi<{ bookings: Booking[] }>('/api/bookings', authRequest)

  return (
    <>
      <PageTitle>My bookings</PageTitle>
      {data ? (
        <BookingList
          bookings={data.bookings}
          onChange={(changed) =>
            setData({ bookings: data.bookings.map((booking) => (booking.id === changed.id ? changed : booking)) })
          }
        />
      ) : error ? (
        <LoadError error={error} onRetry={reload} />
      ) : (
        <Loading>Loading your bookings…</Loading>
      )}
    </>
  )
}

type BookingListProps = {
  bookings: Booking[]
  onChange: (booking: Booking) => void
}

function BookingList({ bookings, onChange }: BookingListProps) {
  const [notice, setNotice] = useState('')
  const noticeRef = useRef<HTMLParagraphElement>(null)

  if (bookings.length === 0) {
    return (
      <p>
        You have no bookings yet.{' '}
        <Link to="/" className="font-medium text-cobalt underline">
          Pick a show
        </Link>
      </p>
    )
  }

  function onReleased(released: Booking) {
    onChange(released)
    const seats = released.seats.map((seat) => seat.label).join(', ')
    setNotice(
      released.status === 'EXPIRED'
        ? `Your hold on ${seats} for ${released.show.title} ran out, so the seats were released.`
        : `You released ${seats} for ${released.show.title}.`,
    )
    // The button that was clicked is gone; don't send keyboard users back to the top.
    noticeRef.current?.focus()
  }

  function onClosed(now: Booking, reason: string) {
    onChange(now)
    setNotice(reason)
    noticeRef.current?.focus()
  }

  function onPaid(paid: Booking) {
    onChange(paid)
    setNotice(`Paid. ${paid.seats.map((seat) => seat.label).join(', ')} for ${paid.show.title} are booked.`)
    noticeRef.current?.focus()
  }

  function onCancelled(cancelled: Booking) {
    onChange(cancelled)
    setNotice(`You cancelled ${cancelled.show.title}. ${refundSummary(cancelled.refunds)}`.trim())
    noticeRef.current?.focus()
  }

  const withStatus = (...statuses: Booking['status'][]) => bookings.filter((booking) => statuses.includes(booking.status))
  return (
    <>
      <p ref={noticeRef} tabIndex={-1} role="status" className={`outline-none ${notice && 'mb-6'}`}>
        {notice}
      </p>
      <div className="grid gap-10">
        <Section title="On hold" bookings={withStatus('PENDING')}>
          {(booking) => <HoldTicket booking={booking} withShow onReleased={onReleased} onPaid={onPaid} onClosed={onClosed} />}
        </Section>
        <Section title="Booked" bookings={withStatus('CONFIRMED')}>
          {(booking) => <PaidTicket booking={booking} stub={<SeatCount booking={booking} />} onCancelled={onCancelled} />}
        </Section>
        <Section title="Released and cancelled" bookings={withStatus('CANCELLED', 'EXPIRED')}>
          {(booking) => (
            <div className="text-ink-soft">
              <Ticket stub={<SeatCount booking={booking} />}>
                <BookingDetails booking={booking} />
                {booking.status === 'EXPIRED' && <p className="mt-2">The hold ran out before it was paid, so the seats were released.</p>}
                {booking.status === 'CANCELLED' && booking.show.cancelledAt && (
                  <p className="mt-2 font-medium text-danger">This show was cancelled.</p>
                )}
                {booking.refunds.map((refund, i) => (
                  <RefundNote key={i} refund={refund} />
                ))}
              </Ticket>
            </div>
          )}
        </Section>
      </div>
    </>
  )
}

type SectionProps = {
  title: string
  bookings: Booking[]
  children: (booking: Booking) => ReactNode
}

function Section({ title, bookings, children }: SectionProps) {
  if (bookings.length === 0) return null
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      <ul className="grid gap-4">
        {bookings.map((booking) => (
          <li key={booking.id}>{children(booking)}</li>
        ))}
      </ul>
    </section>
  )
}

/** For the notice after cancelling: what happens to the money. */
function refundSummary(refunds: Booking['refunds']): string {
  const refund = refunds.at(-1)
  if (!refund) return ''
  const amount = formatMoney(refund.amountMinor, refund.currency)
  return refund.status === 'ISSUED'
    ? `${amount} is being refunded to how you paid.`
    : `Your refund of ${amount} is on its way.`
}

function SeatCount({ booking }: { booking: Booking }) {
  const count = booking.seats.length
  return <span>{count === 1 ? '1 seat' : `${count} seats`}</span>
}
