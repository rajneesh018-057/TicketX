import type { AdminShow } from '../../api/types'

/** On sale, over, or cancelled: a small label in words, not only colour. */
export function ShowStatus({ show }: { show: Pick<AdminShow, 'cancelledAt' | 'past'> }) {
  const [label, tone] = show.cancelledAt
    ? ['Cancelled', 'border-danger text-danger']
    : show.past
      ? ['Over', 'border-rule text-ink-soft']
      : ['On sale', 'border-ok text-ok']
  return (
    <span className={`rounded-full border px-2 py-0.5 font-mono text-xs leading-none font-medium ${tone}`}>{label}</span>
  )
}
