import { ApiError } from '../api/client'
import type { Booking } from '../api/types'
import { authRequest } from '../auth/session'
import type { RazorpayCheckout } from './start'

// Razorpay Standard Web Checkout:
// https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/
// The card or UPI details are typed into Razorpay's own window, never into ours.
const CHECKOUT_SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js'

type CheckoutResult = { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string }
type CheckoutOptions = {
  key: string
  order_id: string
  amount: number
  currency: string
  name: string
  description: string
  prefill?: { email?: string; name?: string }
  theme?: { color?: string }
  handler: (result: CheckoutResult) => void
  modal?: { ondismiss?: () => void; confirm_close?: boolean }
}
type CheckoutFailure = { error: { description?: string; reason?: string } }
type RazorpayWindow = {
  open: () => void
  on: (event: 'payment.failed', listener: (failure: CheckoutFailure) => void) => void
}

declare global {
  interface Window {
    Razorpay?: new (options: CheckoutOptions) => RazorpayWindow
  }
}

let loading: Promise<void> | null = null

/** Loads checkout.js once, when the first payment starts. */
function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve()
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = CHECKOUT_SCRIPT
    script.async = true
    script.onload = () => resolve()
    script.onerror = () => {
      loading = null
      script.remove()
      reject(new ApiError(0, 'CHECKOUT_UNAVAILABLE', 'Razorpay could not be loaded. Check your connection and try again.'))
    }
    document.head.append(script)
  })
  return loading
}

/**
 * The money has been taken by now, so a network or provider hiccup must not
 * leave the booking unconfirmed: retry. Confirming is safe to repeat.
 */
async function confirm(bookingId: string, result: CheckoutResult): Promise<Booking> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { booking } = await authRequest<{ booking: Booking }>(`/api/bookings/${bookingId}/payments/verify`, {
        method: 'POST',
        body: result,
      })
      return booking
    } catch (err) {
      const retryable = err instanceof ApiError && (err.status === 0 || err.status === 502)
      if (!retryable || attempt === 4) throw err
      await new Promise((r) => setTimeout(r, 1000 * attempt))
    }
  }
}

export type PayOutcome = { status: 'paid'; booking: Booking } | { status: 'closed' }

/**
 * Pays for a held booking with Razorpay Checkout, for the order startPayment returned.
 * Resolves 'paid' with the confirmed booking, or 'closed' if the customer closed
 * Checkout without paying. `onFailedAttempt` reports a failed attempt (e.g. a
 * declined card) while Checkout stays open for another try.
 * Rejects with ApiError when our backend or Razorpay refuses.
 */
export async function payWithRazorpay(
  booking: Booking,
  checkout: RazorpayCheckout,
  { email, onFailedAttempt }: { email?: string; onFailedAttempt?: (message: string) => void } = {},
): Promise<PayOutcome> {
  await loadCheckout()

  return new Promise<PayOutcome>((resolve, reject) => {
    const rzp = new window.Razorpay!({
      key: checkout.key,
      order_id: checkout.orderId,
      amount: checkout.amount,
      currency: checkout.currency,
      name: checkout.name,
      description: checkout.description,
      prefill: email ? { email } : undefined,
      theme: { color: '#2338c9' },
      modal: { ondismiss: () => resolve({ status: 'closed' }) },
      handler: (result) => {
        confirm(booking.id, result).then((paid) => resolve({ status: 'paid', booking: paid }), reject)
      },
    })
    rzp.on('payment.failed', (failure) => {
      onFailedAttempt?.(failure.error.description ?? 'The payment did not go through. Try again.')
    })
    rzp.open()
  })
}
