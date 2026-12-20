import type { ComponentProps } from 'react'
import { buttonStyle } from './buttonStyle'

type ButtonProps = Omit<ComponentProps<'button'>, 'className' | 'disabled'> & {
  /** The action is running. Clicks do nothing, but the button keeps the keyboard focus. */
  pending?: boolean
}

export function Button({ type = 'button', pending = false, onClick, ...props }: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      aria-disabled={pending}
      onClick={pending ? undefined : onClick}
      className={buttonStyle}
    />
  )
}
