import { ApiError } from '../api/client'
import type { Booking } from '../api/types'
import { authRequest } from '../auth/session'
import { startPayment } from './start'

/**
 * Pays a hold through the backend's simulated gateway with a test token, which
 * picks the outcome (see Backend/src/payments/gateway.js). No real money.
 *
 * Starts the payment first each time: that reuses the open one (even one whose
 * reply was lost, so it isn't charged twice), or starts a new one after a decline.
 * Rejects with ApiError when the payment doesn't go through.
 */
export async function payWithTestToken(booking: Booking, token: string): Promise<Booking> {
  const { checkout } = await startPayment(booking.id)
  if (checkout.provider !== 'simulated') {
    throw new ApiError(409, 'WRONG_GATEWAY', 'This server now takes real payments. Reload the page.')
  }
  const path = `/api/bookings/${booking.id}/payments/${checkout.paymentId}/charge`
  // A lost reply or a network blip: the money may be taken, so ask again.
  // Charging the same payment again never charges twice.
  for (let attempt = 1; ; attempt++) {
    try {
      const { booking: paid } = await authRequest<{ booking: Booking }>(path, { method: 'POST', body: { token } })
      return paid
    } catch (err) {
      const retryable = err instanceof ApiError && (err.status === 0 || err.code === 'PAYMENT_OUTCOME_UNKNOWN')
      if (!retryable || attempt === 4) throw err
      await new Promise((r) => setTimeout(r, 500 * attempt))
    }
  }
}
