import { Link } from 'react-router'
import type { AdminShow } from '../api/types'
import { useApi } from '../api/useApi'
import { authRequest } from '../auth/session'
import { SalesBar } from '../components/admin/SalesBar'
import { ShowStatus } from '../components/admin/ShowStatus'
import { buttonStyle } from '../components/buttonStyle'
import { LoadError } from '../components/LoadError'
import { Loading } from '../components/Loading'
import { PageTitle } from '../components/PageTitle'
import { formatDateTime, formatMoney } from '../lib/format'

/** The admin area: every show (upcoming first, then past) with its sales. */
export function AdminPage() {
  // The server checks the role itself: a stale "admin" in this tab gets an error here.
  const { data, error, reload } = useApi<{ shows: AdminShow[] }>('/api/admin/shows', authRequest)

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-6">
        <PageTitle>Manage shows</PageTitle>
        <Link to="/admin/shows/new" className={`${buttonStyle} mb-6`}>
          New show
        </Link>
      </div>
      {data ? (
        <AdminShowList shows={data.shows} />
      ) : error ? (
        <LoadError error={error} onRetry={reload} />
      ) : (
        <Loading>Loading shows…</Loading>
      )}
    </>
  )
}

function AdminShowList({ shows }: { shows: AdminShow[] }) {
  if (shows.length === 0) return <p>No shows yet. Create the first one with New show.</p>
  const totals = shows.reduce(
    (t, s) => ({ revenue: t.revenue + s.sales.revenueMinor, booked: t.booked + s.sales.bookedSeats }),
    { revenue: 0, booked: 0 },
  )
  const currency = shows[0].currency
  return (
    <>
      <p className="mb-5 font-mono text-sm text-ink-soft">
        {shows.length} {shows.length === 1 ? 'show' : 'shows'} · {totals.booked} seats sold ·{' '}
        {formatMoney(totals.revenue, currency)} taken
      </p>
      <ul className="grid gap-3">
        {shows.map((show) => (
          <li key={show.id}>
            <AdminShowRow show={show} />
          </li>
        ))}
      </ul>
    </>
  )
}

function AdminShowRow({ show }: { show: AdminShow }) {
  const picture = show.posterUrl ?? show.imageUrl
  return (
    <article
      className={`relative flex gap-4 rounded-lg bg-card p-4 focus-within:ring-2 focus-within:ring-cobalt hover:ring-2 hover:ring-rule sm:gap-5 ${show.cancelledAt || show.past ? 'text-ink-soft' : ''}`}
    >
      {picture ? (
        <img
          src={picture}
          alt=""
          loading="lazy"
          decoding="async"
          className={`aspect-[2/3] w-14 shrink-0 rounded bg-paper object-cover sm:w-16 ${show.cancelledAt ? 'grayscale' : ''}`}
        />
      ) : (
        <div aria-hidden className="aspect-[2/3] w-14 shrink-0 rounded border border-dashed border-rule sm:w-16" />
      )}
      <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-[minmax(0,1fr)_14rem] sm:gap-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="font-display text-2xl leading-tight font-bold">
              {/* Covers the whole row, so all of it opens the show. */}
              <Link to={`/admin/shows/${show.id}`} className="after:absolute after:inset-0">
                {show.title}
              </Link>
            </h2>
            <ShowStatus show={show} />
          </div>
          <p className="mt-0.5 text-sm">
            {show.venue} ·{' '}
            <time dateTime={show.startsAt} className="font-mono">
              {formatDateTime(show.startsAt)}
            </time>
          </p>
        </div>
        <div>
          <p className="flex items-baseline justify-between gap-3">
            <span className="text-lg font-semibold">{formatMoney(show.sales.revenueMinor, show.currency)}</span>
            <span className="font-mono text-xs text-ink-soft">
              {show.sales.refundsPending > 0
                ? `${show.sales.refundsPending} refund${show.sales.refundsPending === 1 ? '' : 's'} pending`
                : show.sales.refundedMinor > 0 && `${formatMoney(show.sales.refundedMinor, show.currency)} refunded`}
            </span>
          </p>
          <div className="mt-1.5">
            <SalesBar sales={show.sales} />
          </div>
        </div>
      </div>
    </article>
  )
}
