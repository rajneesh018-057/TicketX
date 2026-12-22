import type { Refund } from '../api/types'
import { formatDateTime, formatMoney } from '../lib/format'

/** Where the money for a cancelled booking is. */
export function RefundNote({ refund }: { refund: Refund }) {
  const amount = formatMoney(refund.amountMinor, refund.currency)
  if (refund.status === 'PENDING') {
    return <p className="mt-3 text-sm text-ink">Refund of {amount} on its way. You don’t need to do anything.</p>
  }
  return (
    <p className="mt-3 text-sm text-ink">
      {amount} refunded{refund.refundedAt && ` on ${formatDateTime(refund.refundedAt)}`}. Banks take 5–7 working days
      to show it.
    </p>
  )
}
