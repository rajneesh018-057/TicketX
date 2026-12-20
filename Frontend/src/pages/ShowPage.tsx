import { useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { ApiError } from '../api/client'
import type { Booking, Seat, SeatMap } from '../api/types'
import { useApi } from '../api/useApi'
import { authRequest, useSession } from '../auth/session'
import { Button } from '../components/Button'
import { buttonStyle } from '../components/buttonStyle'
import { FormError } from '../components/form'
import { HoldTicket } from '../components/HoldTicket'
import { LoadError } from '../components/LoadError'
import { Loading } from '../components/Loading'
import { PageTitle } from '../components/PageTitle'
import { SeatGrid } from '../components/SeatGrid'
import { Ticket } from '../components/Ticket'
import { formatDateTime, formatMoney } from '../lib/format'

// Same limit as MAX_SEATS_PER_BOOKING in the backend, which enforces it.
const MAX_SEATS = 10

export function ShowPage() {
  const { showId } = useParams()
  const { data, error, reload } = useApi<SeatMap>(`/api/shows/${encodeURIComponent(showId!)}/seats`)

  if (data) return <SeatPicker map={data} reloadMap={reload} />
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

function SeatPicker({ map, reloadMap }: { map: SeatMap; reloadMap: () => void }) {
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
  const panel = useRef<HTMLDivElement>(null)

  const pending = useApi<{ bookings: Booking[] }>(loggedIn ? '/api/bookings?status=PENDING' : null, authRequest)
  const hold = pending.data?.bookings.find((booking) => booking.show.id === show.id)
  // If holds can't be loaded, let the user try anyway: the backend has the final say.
  const ready = session.status === 'guest' || Boolean(pending.data ?? pending.error)

  // A picked seat that someone else took drops out by itself when the map reloads.
  const picked = seats.filter((seat) => seat.status === 'AVAILABLE' && pickedIds.includes(seat.id))
  const yours = new Set((hold ? hold.seats : picked).map((seat) => seat.id))

  function toggle(seat: Seat) {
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
      <p className="-mt-3 mb-10">
        {show.venue}
        <time dateTime={show.startsAt} className="block font-mono text-sm text-ink-soft">
          {formatDateTime(show.startsAt)}
        </time>
      </p>

      <SeatGrid seats={seats} yours={yours} onToggle={ready && !hold && !holding ? toggle : undefined} />

      <div
        ref={panel}
        tabIndex={-1}
        role="region"
        aria-label="Your seats"
        className="sticky bottom-3 outline-none mx-auto mt-8 max-w-2xl drop-shadow-md"
      >
        {!ready ? null : hold ? (
          <HoldTicket key={hold.id} booking={hold} onReleased={onReleased} />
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
  )
}

function explainHoldError(err: ApiError): string {
  if (err.code !== 'SEAT_UNAVAILABLE') return err.message
  const taken = (err.details as { seats?: string[] } | undefined)?.seats ?? []
  if (taken.length === 0) return 'Someone else just took one of your seats. Try again.'
  const verb = taken.length === 1 ? 'was' : 'were'
  return `${taken.join(', ')} ${verb} just taken by someone else. Pick another, or hold the rest.`
}
