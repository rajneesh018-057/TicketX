import { useRef, useState, type FormEvent } from 'react'
import { ApiError } from '../api/client'

/** Messages by field name. The key `form` is for errors that belong to no single field. */
export type FormErrors = Record<string, string | undefined>

/**
 * Submit handling for a form: validates, sends, and collects errors.
 * `toErrors` can attach a backend error to the field it is about.
 */
export function useForm(options: {
  validate: (values: Record<string, string>) => FormErrors
  submit: (values: Record<string, string>) => Promise<void>
  toErrors?: (err: ApiError) => FormErrors | undefined
}) {
  const [errors, setErrors] = useState<FormErrors>({})
  const [pending, setPending] = useState(false)
  const busy = useRef(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy.current) return
    const form = event.currentTarget
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>

    const show = (next: FormErrors) => {
      setErrors(next)
      // Take the user to the first field that needs fixing.
      const first = [...form.elements].find((el) => el instanceof HTMLInputElement && next[el.name])
      if (first instanceof HTMLInputElement) first.focus()
    }

    const invalid = options.validate(values)
    if (Object.keys(invalid).length > 0) return show(invalid)

    busy.current = true
    setPending(true)
    setErrors({})
    try {
      await options.submit(values)
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      show(options.toErrors?.(err) ?? { form: err.message })
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  return { errors, pending, onSubmit }
}
