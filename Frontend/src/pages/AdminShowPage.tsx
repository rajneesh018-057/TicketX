import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import type { AdminShow } from '../api/types'
import { useApi } from '../api/useApi'
import { authRequest } from '../auth/session'
import { CancelShow } from '../components/admin/CancelShow'
import { SalesBar } from '../components/admin/SalesBar'
import { ShowForm } from '../components/admin/ShowForm'
import { ShowStatus } from '../components/admin/ShowStatus'
import { LoadError } from '../components/LoadError'
import { Loading } from '../components/Loading'
import { PageTitle } from '../components/PageTitle'
import { formatDateTime, formatMoney } from '../lib/format'

const backLink = (
  <Link to="/admin" className="mb-3 inline-block text-sm font-medium text-cobalt underline">
    ← All shows
  </Link>
)

/** /admin/shows/new */
export function NewShowPage() {
  const navigate = useNavigate()
  return (
    <>
      {backLink}
      <PageTitle>New show</PageTitle>
      <div className="max-w-2xl">
        <ShowForm
          onSaved={(show) =>
            navigate(`/admin/shows/${show.id}`, {
              state: { notice: `Created. ${show.title} is on sale with ${show.sales.totalSeats} seats.` },
            })
          }
        />
      </div>
    </>
  )
}

/** /admin/shows/:showId: sales, editing, and cancelling. */
export function AdminShowPage() {
  const { showId } = useParams()
  const location = useLocation()
  const { data, error, reload, setData } = useApi<{ show: AdminShow }>(
    `/api/admin/shows/${encodeURIComponent(showId!)}`,
    authRequest,
  )
  const navigate = useNavigate()
  const [notice, setNotice] = useState<string | undefined>((location.state as { notice?: string } | null)?.notice)
  // Shown once: drop it from the history entry, so a reload doesn't show it again.
  useEffect(() => {
    if ((location.state as { notice?: string } | null)?.notice) navigate('.', { replace: true, state: null })
  }, [location.state, navigate])

  if (!data) {
    if (error?.status === 404 || error?.status === 400) {
      return (
        <>
          {backLink}
          <PageTitle>Show not found</PageTitle>
        </>
      )
    }
    return error ? <LoadError error={error} onRetry={reload} /> : <Loading>Loading show…</Loading>
  }

  const { show } = data
  return (
    <>
      {backLink}
      <PageTitle>{show.title}</PageTitle>
      <div className="-mt-3 mb-6 flex flex-wrap items-center gap-x-4 gap-y-2">
        <ShowStatus show={show} />
        <span>
          {show.venue} ·{' '}
          <time dateTime={show.startsAt} className="font-mono text-sm">
            {formatDateTime(show.startsAt)}
          </time>
        </span>
        <Link to={`/shows/${show.id}`} className="text-sm font-medium text-cobalt underline">
          Open the public page
        </Link>
      </div>

      <p role="status" className="mb-6 rounded border-l-4 border-ok bg-card px-4 py-3 empty:hidden">
        {notice}
      </p>

      <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="order-2 max-w-2xl lg:order-1">
          {show.cancelledAt ? (
            <div className="rounded-lg border-2 border-danger bg-card p-5">
              <h2 className="text-lg font-semibold text-danger">Cancelled on {formatDateTime(show.cancelledAt)}</h2>
              {show.cancelReason && <p className="mt-1">Reason given: {show.cancelReason}</p>}
              <p className="mt-2 text-ink-soft">A cancelled show can’t be edited or put back on sale.</p>
            </div>
          ) : (
            <>
              <ShowForm
                key={show.startsAt + show.title + show.priceMinor + show.imageUrl + show.posterUrl}
                show={show}
                onSaved={(saved) => {
                  setData({ show: saved })
                  setNotice('Changes saved.')
                  window.scrollTo({ top: 0, behavior: 'smooth' })
                }}
              />
              {!show.past && (
                <CancelShow
                  show={show}
                  onCancelled={({ show: cancelled, cancel }) => {
                    setData({ show: cancelled })
                    setNotice(
                      cancel.alreadyCancelled
                        ? 'This show was already cancelled.'
                        : `Cancelled. ${cancel.bookingsCancelled} paid booking${cancel.bookingsCancelled === 1 ? '' : 's'} refunded, ${cancel.holdsReleased} hold${cancel.holdsReleased === 1 ? '' : 's'} released.`,
                    )
                    window.scrollTo({ top: 0, behavior: 'smooth' })
                  }}
                />
              )}
            </>
          )}
        </div>
        <SalesSummary show={show} onRefresh={reload} />
      </div>
    </>
  )
}

function SalesSummary({ show, onRefresh }: { show: AdminShow; onRefresh: () => void }) {
  const { sales, currency } = show
  const figures: [string, string][] = [
    ['Taken', formatMoney(sales.revenueMinor, currency)],
    ['Paid bookings', String(sales.confirmedBookings)],
    ['Refunded', formatMoney(sales.refundedMinor, currency)],
    ['Refunds pending', String(sales.refundsPending)],
  ]
  return (
    <section aria-labelledby="sales-title" className="order-1 rounded-lg bg-card p-5 lg:order-2 lg:sticky lg:top-4">
      <div className="flex items-baseline justify-between">
        <h2 id="sales-title" className="font-display text-2xl font-bold">
          Sales
        </h2>
        <button type="button" onClick={onRefresh} className="cursor-pointer text-sm text-cobalt underline">
          Refresh
        </button>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
        {figures.map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-ink-soft">{label}</dt>
            <dd className="text-xl font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4">
        <SalesBar sales={sales} />
      </div>
      <p className="mt-3 text-sm text-ink-soft">{formatMoney(show.priceMinor, currency)} a seat now.</p>
    </section>
  )
}
