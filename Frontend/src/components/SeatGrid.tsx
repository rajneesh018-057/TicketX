import { type KeyboardEvent, useRef, useState } from 'react'
import type { Seat } from '../api/types'

type SeatLook = 'free' | 'yours' | 'held' | 'booked'

const looks: Record<SeatLook, string> = {
  free: 'border-ink-soft bg-card',
  yours: 'border-cobalt bg-cobalt text-white',
  held: 'seat-held border-transparent',
  booked: 'border-transparent bg-booked',
}

const spoken: Record<SeatLook, string> = {
  free: 'free',
  yours: 'yours',
  held: 'on hold',
  booked: 'booked',
}

const seatBox = 'grid place-items-center rounded-t-md rounded-b-xs border font-mono'

const arrows: Record<string, [rowStep: number, columnStep: number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
}

type SeatGridProps = {
  seats: Seat[]
  /** Seats this user has picked or is holding. */
  yours: ReadonlySet<number>
  /** Missing when seats can't be picked right now. */
  onToggle?: (seat: Seat) => void
}

/**
 * The whole map is one stop for the Tab key; the arrow keys move between seats,
 * skipping the ones that can't be picked.
 */
export function SeatGrid({ seats, yours, onToggle }: SeatGridProps) {
  const rows = new Map<string, Seat[]>()
  for (const seat of seats) {
    const row = rows.get(seat.row)
    if (row) row.push(seat)
    else rows.set(seat.row, [seat])
  }
  const columns = Math.max(...[...rows.values()].map((row) => row.length))

  const grid = useRef<HTMLDivElement>(null)
  const [lastFocused, setLastFocused] = useState<number>()
  const isClickable = (seat: Seat) => onToggle !== undefined && ['free', 'yours'].includes(lookOf(seat, yours))
  const tabStop = seats.find((seat) => seat.id === lastFocused && isClickable(seat)) ?? seats.find(isClickable)

  function onKeyDown(event: KeyboardEvent) {
    const step = arrows[event.key]
    if (!step || !tabStop || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    const seatRows = [...rows.values()]
    let row = seatRows.findIndex((rowSeats) => rowSeats.includes(tabStop))
    let column = seatRows[row].indexOf(tabStop)
    let next: Seat | undefined
    do {
      row += step[0]
      column += step[1]
      next = seatRows[row]?.[column]
    } while (next && !isClickable(next))
    if (next) grid.current?.querySelector<HTMLElement>(`[data-seat="${next.id}"]`)?.focus()
  }

  return (
    <div className="mx-auto" style={{ maxWidth: `${columns * 3}rem` }}>
      <ul className="mb-6 flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm">
        <LegendItem look="free">Free</LegendItem>
        <LegendItem look="yours">Yours</LegendItem>
        <LegendItem look="held">On hold</LegendItem>
        <LegendItem look="booked">Booked</LegendItem>
      </ul>

      <p className="mx-6 mb-6 rounded-t-[50%] border-t-4 border-ink pt-2 text-center text-sm text-ink-soft">
        Front
      </p>

      <div
        ref={grid}
        role="group"
        aria-label="Seats. Use the arrow keys to move between them."
        onKeyDown={onKeyDown}
        className="grid gap-0.5 sm:gap-1.5"
      >
        {[...rows].map(([row, rowSeats]) => (
          <div
            key={row}
            role="group"
            aria-label={`Row ${row}`}
            className="grid items-center gap-0.5 sm:gap-1.5"
            style={{ gridTemplateColumns: `1rem repeat(${columns}, minmax(0, 1fr))` }}
          >
            <span aria-hidden className="font-mono text-xs text-ink-soft">
              {row}
            </span>
            {rowSeats.map((seat) => {
              const look = lookOf(seat, yours)
              const clickable = isClickable(seat)
              return (
                <button
                  key={seat.id}
                  type="button"
                  data-seat={seat.id}
                  tabIndex={seat === tabStop ? 0 : -1}
                  onFocus={() => setLastFocused(seat.id)}
                  disabled={!clickable}
                  aria-pressed={look === 'yours'}
                  aria-label={`${seat.row} ${seat.number}, ${spoken[look]}`}
                  onClick={() => onToggle?.(seat)}
                  className={`${seatBox} aspect-square scroll-mb-60 text-[0.625rem] motion-safe:transition-colors motion-safe:duration-500 sm:text-xs ${looks[look]} ${
                    clickable ? 'cursor-pointer hover:border-cobalt hover:ring-2 hover:ring-cobalt' : ''
                  }`}
                >
                  {look === 'booked' ? '×' : seat.number}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

function lookOf(seat: Seat, yours: ReadonlySet<number>): SeatLook {
  if (seat.status === 'BOOKED') return 'booked'
  if (yours.has(seat.id)) return 'yours'
  return seat.status === 'HELD' ? 'held' : 'free'
}

function LegendItem({ look, children }: { look: SeatLook; children: string }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden className={`${seatBox} size-5 text-xs ${looks[look]}`}>
        {look === 'booked' && '×'}
      </span>
      {children}
    </li>
  )
}
