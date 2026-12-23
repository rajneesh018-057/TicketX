import { authRequest } from '../auth/session'

type CommonCheckout = { amount: number; currency: string; name: string; description: string }

/** Razorpay Standard Checkout: the order to open in Razorpay's window. */
export type RazorpayCheckout = CommonCheckout & { provider: 'razorpay'; key: string; orderId: string }

/** The simulated gateway (no real money): the payment to charge, and the test tokens that pick the outcome. */
export type TestCheckout = CommonCheckout & { provider: 'simulated'; paymentId: string; testTokens: string[] }

/** What our backend returns for POST /api/bookings/:id/payments. */
export type StartedPayment = {
  payment: { id: string; status: string }
  checkout: RazorpayCheckout | TestCheckout
}

/**
 * Starts paying a hold. The backend says which gateway it uses.
 * One key per call: if this request is sent twice, the backend answers both
 * with the same payment, and while a payment is open it returns that one.
 */
export function startPayment(bookingId: string): Promise<StartedPayment> {
  return authRequest<StartedPayment>(`/api/bookings/${bookingId}/payments`, {
    method: 'POST',
    headers: { 'Idempotency-Key': crypto.randomUUID() },
  })
}
