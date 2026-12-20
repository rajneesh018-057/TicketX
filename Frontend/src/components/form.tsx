import { useId, useState, type ComponentProps, type ReactNode } from 'react'
import { Button } from './Button'

type FieldProps = Omit<ComponentProps<'input'>, 'id' | 'className'> & {
  label: string
  name: string
  hint?: string
  error?: string
}

export function Field({ label, hint, error, type = 'text', ...input }: FieldProps) {
  const id = useId()
  const [revealed, setRevealed] = useState(false)
  const isPassword = type === 'password'
  const note = error ?? hint

  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {isPassword && (
          <button
            type="button"
            aria-pressed={revealed}
            onClick={() => setRevealed(!revealed)}
            className="cursor-pointer text-sm text-cobalt underline"
          >
            {revealed ? 'Hide password' : 'Show password'}
          </button>
        )}
      </div>
      <input
        {...input}
        id={id}
        type={isPassword && revealed ? 'text' : type}
        aria-invalid={Boolean(error)}
        aria-describedby={note ? `${id}-note` : undefined}
        className="w-full rounded border border-ink-soft bg-card px-3 py-2 aria-invalid:border-danger"
      />
      {note && (
        <p id={`${id}-note`} className={`mt-1 text-sm ${error ? 'text-danger' : 'text-ink-soft'}`}>
          {note}
        </p>
      )}
    </div>
  )
}

export function FormError({ children }: { children?: ReactNode }) {
  return (
    <p role="alert" className="font-medium text-danger empty:hidden">
      {children}
    </p>
  )
}

export function SubmitButton({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <Button type="submit" pending={pending}>
      {children}
    </Button>
  )
}
