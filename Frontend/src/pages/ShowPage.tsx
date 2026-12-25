import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { ApiError } from '../api/client'
import type { Booking, Seat, SeatMap } from '../api/types'
import { useApi } from '../api/useApi'
import { authRequest, useSession } from '../auth/session'
import { Button } from '../components/Button'
import { buttonStyle } from '../components/buttonStyle'
import { FormError } from '../components/form'
import { BookingSeats } from '../components/BookingSeats'
import { HoldTicket } from '../components/HoldTicket'
import { LoadError } from '../components/LoadError'
import { Loading } from '../components/Loading'
import { PageTitle } from '../components/PageTitle'
import { SeatGrid } from '../components/SeatGrid'
import { Ticket } from '../components/Ticket'
import { formatDateTime, formatMoney } from '../lib/format'
import { applySeatChanges, type LiveStatus, useLiveSeats } from '../live/useLiveSeats'

// Same limit as MAX_SEATS_PER_BOOKING in the backend, which enforces it.
const MAX_SEATS = 10

export function ShowPage() {
  const { showId } = useParams()
  const { data, error, reload, requestedAt } = useApi<SeatMap>(`/api/shows/${encodeURIComponent(showId!)}/seats`)

  // Seats change live while the page is open. Each (re)connect reloads the map,
  // because changes made while disconnected are not sent again.
  const id = Number(showId)
  const live = useLiveSeats(Number.isInteger(id) && id > 0 ? id : null, reload)
  const { forget } = live
  // A loaded map already includes the changes that arrived before it was requested.
  useEffect(() => {
    if (data) forget(requestedAt)
  }, [data, requestedAt, forget])

  if (data) {
    const seats = applySeatChanges(data.seats, live.changes, requestedAt)
    return <SeatPicker map={{ ...data, seats }} reloadMap={reload} liveStatus={live.status} />
  }
  if (error?.status === 404 || error?.status === 400) {
    return (
      <>
        <PageTitle>Show not found</PageTitle>
        <Link to="/" className="font-medium text-cobalt underline">
          See all shows
        </Link>
      </>
    )
  }
  return error ? <LoadError error={error} onRetry={reload} /> : <Loading>Loading seats…</Loading>
}

type SeatPickerProps = { map: SeatMap; reloadMap: () => void; liveStatus: LiveStatus }

function SeatPicker({ map, reloadMap, liveStatus }: SeatPickerProps) {
  const { show, seats } = map
  const session = useSession()
  const loggedIn = session.status === 'user'

  // The seats a guest picked come back in the address after logging in.
  const [searchParams, setSearchParams] = useSearchParams()
  const [pickedIds, setPickedIds] = useState(() =>
    (searchParams.get('seats') ?? '').split(',').map(Number).slice(0, MAX_SEATS),
  )
  const [message, setMessage] = useState('')
  const [holding, setHolding] = useState(false)
  // The booking just paid for here, shown until the user picks more seats.
  const [paid, setPaid] = useState<Booking>()
  const panel = useRef<HTMLDivElement>(null)

  const pending = useApi<{ bookings: Booking[] }>(loggedIn ? '/api/bookings?status=PENDING' : null, authRequest)
  const hold = pending.data?.bookings.find((booking) => booking.show.id === show.id)
  // If holds can't be loaded, let the user try anyway: the backend has the final say.
  const ready = session.status === 'guest' || Boolean(pending.data ?? pending.error)

  // A picked seat that someone else takes drops out by itself, as soon as the map shows it.
  const picked = seats.filter((seat) => seat.status === 'AVAILABLE' && pickedIds.includes(seat.id))
  const yours = new Set((hold ? hold.seats : picked).map((seat) => seat.id))
  // Say which, until the user changes their picks. Not while holding: our own
  // hold makes the seats HELD a moment before the reply arrives.
  const lost = holding ? [] : seats.filter((seat) => seat.status !== 'AVAILABLE' && pickedIds.includes(seat.id))

  function toggle(seat: Seat) {
    setPaid(undefined)
    if (yours.has(seat.id)) {
      setMessage('')
      setPickedIds(picked.filter((other) => other.id !== seat.id).map((other) => other.id))
    } else if (picked.length >= MAX_SEATS) {
      setMessage(`You can hold up to ${MAX_SEATS} seats at once.`)
    } else {
      setMessage('')
      setPickedIds([...picked.map((other) => other.id), seat.id])
    }
  }

  async function holdPicked() {
    setHolding(true)
    setMessage('')
    try {
      const { booking } = await authRequest<{ booking: Booking }>(`/api/shows/${show.id}/holds`, {
        method: 'POST',
        body: { seatIds: picked.map((seat) => seat.id) },
      })
      focusPanel()
      pending.setData({ bookings: [booking, ...(pending.data?.bookings ?? [])] })
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      setMessage(explainHoldError(err))
      // The hold may exist after all: made in another tab, or the reply got lost.
      pending.reload()
    } finally {
      setHolding(false)
      reloadMap()
    }
  }

  // Holding and releasing replace the button that was clicked; stay next to it.
  function focusPanel() {
    panel.current?.focus({ preventScroll: true })
  }

  function onPaid(booking: Booking) {
    setPickedIds([])
    setSearchParams({}, { replace: true, preventScrollReset: true })
    setPaid(booking)
    focusPanel()
    pending.setData({ bookings: pending.data!.bookings.filter((other) => other.id !== booking.id) })
    reloadMap()
  }

  // Paying found the hold gone: show it as it is now, with the reason.
  function onClosed(booking: Booking, reason: string) {
    if (booking.status === 'CONFIRMED') return onPaid(booking)
    onReleased(booking)
    setMessage(reason)
  }

  function onReleased(released: Booking) {
    // Forget the old picks, also in the address, or the released seats come back picked.
    setPickedIds([])
    setSearchParams({}, { replace: true, preventScrollReset: true })
    focusPanel()
    pending.setData({ bookings: pending.data!.bookings.filter((booking) => booking.id !== released.id) })
    reloadMap()
  }

  return (
    <>
      <PageTitle>{show.title}</PageTitle>
      <p className={`-mt-3 ${show.imageUrl ? 'mb-6' : 'mb-10'}`}>
        {show.venue}
        <time dateTime={show.startsAt} className="block font-mono text-sm text-ink-soft">
          {formatDateTime(show.startsAt)}
        </time>
      </p>
      {show.imageUrl && (
        <img
          src={show.imageUrl}
          alt=""
          decoding="async"
          className={`h-44 w-full rounded-lg bg-card object-cover sm:h-64 ${show.posterUrl || show.description ? 'mb-6' : 'mb-10'}`}
        />
      )}
      {(show.posterUrl || show.description) && (
        <div className="mb-10 flex items-start gap-5 sm:gap-6">
          {show.posterUrl && (
            <img
              src={show.posterUrl}
              alt={`Poster for ${show.title}`}
              decoding="async"
              className={`relative aspect-[2/3] w-24 shrink-0 rounded-md bg-card object-cover shadow-md ring-4 ring-paper sm:w-36 ${show.imageUrl ? '-mt-16 ml-3 sm:-mt-24 sm:ml-6' : ''}`}
            />
          )}
          {show.description && <p className="max-w-prose leading-relaxed">{show.description}</p>}
        </div>
      )}

      {show.cancelledAt ? (
        <div role="status" className="rounded-lg border-2 border-danger bg-card p-5 sm:p-6">
          <h2 className="text-lg font-semibold text-danger">This show was cancelled</h2>
          {show.cancelReason && <p className="mt-1">{show.cancelReason}</p>}
          <p className="mt-3 text-ink-soft">
            Seats can’t be booked. Everyone who paid gets a full refund automatically.{' '}
            {loggedIn && (
              <Link to="/bookings" className="font-medium text-cobalt underline">
                See my bookings
              </Link>
            )}
          </p>
          <p className="mt-3">
            <Link to="/" className="font-medium text-cobalt underline">
              See other shows
            </Link>
          </p>
        </div>
      ) : (
        <>
          <LiveNote status={liveStatus} />
          <SeatGrid seats={seats} yours={yours} onToggle={ready && !hold && !holding ? toggle : undefined} />

          <div
            ref={panel}
            tabIndex={-1}
            role="region"
            aria-label="Your seats"
            className="sticky bottom-3 outline-none mx-auto mt-8 max-w-2xl drop-shadow-md"
          >
            {!ready ? null : hold ? (
              <HoldTicket key={hold.id} booking={hold} onReleased={onReleased} onPaid={onPaid} onClosed={onClosed} />
            ) : paid ? (
              <Ticket stub={<span className="text-base font-semibold sm:text-lg">Paid</span>}>
                <h2 className="mb-1 text-lg font-semibold">Your seats are booked</h2>
                <BookingSeats booking={paid} />
                <p className="mt-3">
                  <Link to="/bookings" className="font-medium text-cobalt underline">
                    See my bookings
                  </Link>
                </p>
              </Ticket>
            ) : (
              <Ticket
                stub={
                  <>
                    <span className="text-base font-semibold sm:text-lg">
                      {formatMoney(show.priceMinor * picked.length, show.currency)}
                    </span>
                    <span>{picked.length === 1 ? '1 seat' : `${picked.length} seats`}</span>
                  </>
                }
              >
                <p aria-live="polite" className={picked.length ? 'font-mono text-sm' : ''}>
                  {picked.length
                    ? picked.map((seat) => seat.label).join(', ')
                    : `Pick up to ${MAX_SEATS} seats. Each costs ${formatMoney(show.priceMinor, show.currency)}.`}
                </p>
                {lost.length > 0 && !message && (
                  <p role="status" className="mt-1 text-sm font-medium text-danger">
                    {lost.map((seat) => seat.label).join(', ')} {lost.length === 1 ? 'was' : 'were'} just taken by someone
                    else.
                  </p>
                )}
                <FormError>{message}</FormError>
                {picked.length > 0 && (
                  <div className="mt-3">
                    {loggedIn ? (
                      <Button onClick={holdPicked} pending={holding}>
                        {holding ? 'Holding seats…' : 'Hold seats'}
                      </Button>
                    ) : (
                      <Link
                        to="/login"
                        state={{ from: `/shows/${show.id}?seats=${picked.map((seat) => seat.id).join(',')}` }}
                        className={buttonStyle}
                      >
                        Log in to hold seats
                      </Link>
                    )}
                  </div>
                )}
              </Ticket>
            )}
          </div>
        </>
      )}
    </>
  )
}

/** Whether the seat map is following changes right now. */
function LiveNote({ status }: { status: LiveStatus }) {
  return (
    <p className="mb-4 flex items-center justify-end gap-2 font-mono text-xs text-ink-soft">
      {status === 'live' && (
        <>
          <span aria-hidden className="size-2 rounded-full bg-ok" />
          Seats update live
        </>
      )}
      <span role="status">
        {status === 'offline' && (
          <span className="flex items-center gap-2">
            <span aria-hidden className="size-2 rounded-full bg-marigold" />
            Reconnecting… seats may be out of date
          </span>
        )}
      </span>
    </p>
  )
}

function explainHoldError(err: ApiError): string {
  if (err.code !== 'SEAT_UNAVAILABLE') return err.message
  const taken = (err.details as { seats?: string[] } | undefined)?.seats ?? []
  if (taken.length === 0) return 'Someone else just took one of your seats. Try again.'
  const verb = taken.length === 1 ? 'was' : 'were'
  return `${taken.join(', ')} ${verb} just taken by someone else. Pick another, or hold the rest.`
}
