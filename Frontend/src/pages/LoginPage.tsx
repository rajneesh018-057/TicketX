import { Link, useLocation } from 'react-router'
import { login } from '../auth/session'
import { Field, FormError, SubmitButton } from '../components/form'
import { PageTitle } from '../components/PageTitle'
import { Ticket } from '../components/Ticket'
import { useForm, type FormErrors } from '../components/useForm'

function validate(values: Record<string, string>): FormErrors {
  const errors: FormErrors = {}
  if (!values.login.trim()) errors.login = 'Enter your email or username.'
  if (!values.password) errors.password = 'Enter your password.'
  return errors
}

export function LoginPage() {
  const { state } = useLocation()
  const { errors, pending, onSubmit } = useForm({
    validate,
    submit: ({ login: identifier, password }) => login({ login: identifier, password }),
    toErrors: (err) =>
      err.code === 'INVALID_CREDENTIALS'
        ? { form: 'No account matches that login and password. Check both and try again.' }
        : undefined,
  })

  return (
    <div className="mx-auto max-w-2xl">
      <PageTitle>Log in</PageTitle>
      <Ticket
        stub={
          <>
            New here?
            <Link to="/register" state={state} className="mt-1 font-semibold text-cobalt underline">
              Sign up
            </Link>
          </>
        }
      >
        <form onSubmit={onSubmit} noValidate className="grid gap-5">
          <Field
            label="Email or username"
            name="login"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            error={errors.login}
          />
          <Field
            label="Password"
            name="password"
            type="password"
            autoComplete="current-password"
            error={errors.password}
          />
          <FormError>{errors.form}</FormError>
          <SubmitButton pending={pending}>{pending ? 'Logging in…' : 'Log in'}</SubmitButton>
        </form>
      </Ticket>
    </div>
  )
}
