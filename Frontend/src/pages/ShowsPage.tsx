import { Link } from 'react-router'
import type { ShowListItem } from '../api/types'
import { useApi } from '../api/useApi'
import { LoadError } from '../components/LoadError'
import { Loading } from '../components/Loading'
import { PageTitle } from '../components/PageTitle'
import { Ticket } from '../components/Ticket'
import { formatDateTime, formatMoney } from '../lib/format'

export function ShowsPage() {
  const { data, error, reload } = useApi<{ shows: ShowListItem[] }>('/api/shows')

  return (
    <>
      <PageTitle>Shows</PageTitle>
      {data ? (
        <ShowList shows={data.shows} />
      ) : error ? (
        <LoadError error={error} onRetry={reload} />
      ) : (
        <Loading>Loading shows…</Loading>
      )}
    </>
  )
}

function ShowList({ shows }: { shows: ShowListItem[] }) {
  if (shows.length === 0) return <p>No shows are on sale right now. New ones will appear here.</p>
  return (
    <ul className="grid gap-4">
      {shows.map((show) => (
        <li key={show.id}>
          <ShowTicket show={show} />
        </li>
      ))}
    </ul>
  )
}

function ShowTicket({ show }: { show: ShowListItem }) {
  return (
    <Ticket
      tone="link"
      stub={
        <>
          <span className="text-base font-semibold sm:text-lg">{formatMoney(show.priceMinor, show.currency)}</span>
          <span>{seatsLeft(show.availableSeats)}</span>
        </>
      }
    >
      <h2 className="font-display text-3xl leading-tight font-bold text-balance">
        {/* The ::after covers the whole ticket, so all of it is clickable. */}
        <Link to={`/shows/${show.id}`} className="after:absolute after:inset-0">
          {show.title}
        </Link>
      </h2>
      <p className="mt-1">{show.venue}</p>
      <time dateTime={show.startsAt} className="mt-3 block font-mono text-sm text-ink-soft">
        {formatDateTime(show.startsAt)}
      </time>
    </Ticket>
  )
}

function seatsLeft(count: number): string {
  // Not "sold out": held seats can become free again.
  if (count === 0) return 'No seats free'
  return count === 1 ? '1 seat left' : `${count} seats left`
}
