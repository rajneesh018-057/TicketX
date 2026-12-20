const LOCALE = 'en-IN'

const dayFormat = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' })
const timeFormat = new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit' })

/** "Tue, 22 Dec, 9:15 pm", in the viewer's time zone. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso)
  return `${dayFormat.format(date)}, ${timeFormat.format(date)}`
}

/** Amounts arrive in minor units: 25000 paise is "₹250". */
export function formatMoney(amountMinor: number, currency: string): string {
  return new Intl.NumberFormat(LOCALE, {
    style: 'currency',
    currency,
    trailingZeroDisplay: 'stripIfInteger',
  }).format(amountMinor / 100)
}

/** "4:05" for 245,000 ms. Never below 0:00. */
export function formatCountdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
