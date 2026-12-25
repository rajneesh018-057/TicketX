import { useId, useState } from 'react'
import { ApiError } from '../../api/client'
import type { AdminShow, CancelResult } from '../../api/types'
import { authRequest } from '../../auth/session'
import { formatMoney } from '../../lib/format'
import { FormError } from '../form'

const MAX_REASON = 300

/**
 * Cancelling a show, behind a deliberate step: the admin opens it, sees what
 * will happen to the bookings, and ticks a box before the button works.
 */
export function CancelShow({ show, onCancelled }: { show: AdminShow; onCancelled: (result: CancelResult) => void }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [sure, setSure] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const { sales, currency } = show

  async function cancel() {
    if (!sure) return setError('Tick the box to confirm.')
    if (pending) return
    setPending(true)
    setError('')
    try {
      const result = await authRequest<CancelResult>(`/api/admin/shows/${show.id}/cancel`, {
        method: 'POST',
        body: reason.trim() ? { reason: reason.trim() } : {},
      })
      onCancelled(result)
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      setError(err.message)
    } finally {
      setPending(false)
    }
  }

  return (
    <section aria-labelledby={`${id}-title`} className="mt-12 border-t-2 border-danger/40 pt-5">
      <h2 id={`${id}-title`} className="font-display text-2xl font-bold">
        Cancel this show
      </h2>
      {!open ? (
        <>
          <p className="mt-1 text-ink-soft">Takes it off sale and refunds everyone who paid. It can’t be undone.</p>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="mt-3 cursor-pointer rounded border-2 border-danger px-4 py-2 font-medium text-danger hover:bg-danger hover:text-white"
          >
            Cancel show…
          </button>
        </>
      ) : (
        <div className="mt-3 grid gap-4 rounded-lg border-2 border-danger bg-card p-5">
          <ul className="list-disc pl-5">
            <li>It leaves the show list, and no one can hold its seats.</li>
            <li>
              {sales.confirmedBookings === 0
                ? 'No paid bookings to refund.'
                : `${sales.confirmedBookings} paid booking${sales.confirmedBookings === 1 ? '' : 's'} cancelled and ${formatMoney(sales.revenueMinor, currency)} refunded in full.`}
            </li>
            <li>{sales.heldSeats === 0 ? 'No seats on hold right now.' : `${sales.heldSeats} seat${sales.heldSeats === 1 ? '' : 's'} on hold released.`}</li>
            <li>People looking at the show page see it cancelled straight away.</li>
          </ul>
          <div>
            <div className="mb-1 flex items-baseline justify-between">
              <label htmlFor={`${id}-reason`} className="font-medium">
                Reason <span className="font-normal text-ink-soft">(optional, shown to customers)</span>
              </label>
              <span className="font-mono text-xs text-ink-soft">
                {reason.length}/{MAX_REASON}
              </span>
            </div>
            <textarea
              id={`${id}-reason`}
              rows={2}
              maxLength={MAX_REASON}
              value={reason}
              placeholder="e.g. The screen is closed for repairs."
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded border border-ink-soft bg-card px-3 py-2"
            />
          </div>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={sure} onChange={(e) => {
                setSure(e.target.checked)
                setError('')
              }} className="mt-1 size-4 accent-danger" />
            <span>I understand this cancels {show.title} for everyone and can’t be undone.</span>
          </label>
          <FormError>{error}</FormError>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={cancel}
              aria-disabled={pending || !sure}
              className="cursor-pointer rounded bg-danger px-5 py-2.5 font-medium text-white hover:brightness-110 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            >
              {pending ? 'Cancelling…' : 'Cancel show and refund'}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="cursor-pointer text-ink-soft underline">
              Keep the show
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
