import type { ShowSales } from '../../api/types'

/**
 * How full a show is: booked, held and free seats as one bar, in the seat
 * map's colours (held seats are striped there too). The numbers are written
 * out beside it, so the bar is never the only way to read them.
 */
export function SalesBar({ sales }: { sales: ShowSales }) {
  const { totalSeats, bookedSeats, heldSeats, availableSeats } = sales
  const pct = (n: number) => (totalSeats ? `${(n / totalSeats) * 100}%` : '0%')
  return (
    <div>
      <div aria-hidden className="flex h-2.5 overflow-hidden rounded-full border border-rule bg-card">
        <span className="bg-booked" style={{ width: pct(bookedSeats) }} />
        <span className="seat-held" style={{ width: pct(heldSeats) }} />
      </div>
      <p className="mt-1.5 font-mono text-xs text-ink-soft">
        {bookedSeats} booked · {heldSeats} on hold · {availableSeats} free of {totalSeats}
      </p>
    </div>
  )
}
