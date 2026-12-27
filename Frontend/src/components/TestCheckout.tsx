  import { useId, useState } from 'react'
import { formatMoney } from '../lib/format'
import type { TestCheckout as TestCheckoutData } from '../payments/start'
import { Button } from './Button'

// What each of the simulated gateway's test tokens does (Backend/src/payments/gateway.js).
const OUTCOMES: Record<string, string> = {
  tok_success: 'Payment goes through',
  tok_slow: 'Goes through after a few seconds',
  tok_declined: 'Card is declined',
  tok_insufficient_funds: 'Not enough money on the card',
  tok_unavailable: 'Payment gateway is down',
  tok_lost_reply: 'Goes through, but the reply is lost (TicketX asks again)',
}

type TestCheckoutProps = {
  checkout: TestCheckoutData
  pending: boolean
  onPay: (token: string) => void
  onClose: () => void
}

/**
 * Stands in for a real gateway's card form when the server uses the simulated
 * gateway: no card details, and no money moves. The chosen outcome is sent as a test token.
 */
export function TestCheckout({ checkout, pending, onPay, onClose }: TestCheckoutProps) {
  const [token, setToken] = useState(checkout.testTokens[0])
  const name = useId()

  return (
    <fieldset className="grid w-full max-w-md gap-3 rounded border-2 border-dashed border-rule p-4">
      <legend className="px-1 font-semibold">Test payment</legend>
      <p className="text-sm text-ink-soft">No real money moves. Choose what the payment does.</p>
      <div className="grid gap-1.5">
        {checkout.testTokens.map((value) => (
          <label key={value} className="flex cursor-pointer items-start gap-2">
            <input
              type="radio"
              name={name}
              value={value}
              checked={token === value}
              onChange={() => setToken(value)}
              autoFocus={token === value}
              className="mt-1 accent-cobalt"
            />
            <span>{OUTCOMES[value] ?? value}</span>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Button onClick={() => onPay(token)} pending={pending}>
          {pending ? 'Paying…' : `Pay ${formatMoney(checkout.amount, checkout.currency)}`}
        </Button>
        <button
          type="button"
          onClick={pending ? undefined : onClose}
          aria-disabled={pending}
          className="cursor-pointer font-medium text-cobalt underline aria-disabled:cursor-default aria-disabled:opacity-60"
        >
          Don’t pay now
        </button>
      </div>
    </fieldset>
  )
}
