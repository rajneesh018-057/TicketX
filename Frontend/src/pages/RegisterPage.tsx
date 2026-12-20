import { Link, useLocation } from 'react-router'
import { register } from '../auth/session'
import { Field, FormError, SubmitButton } from '../components/form'
import { PageTitle } from '../components/PageTitle'
import { Ticket } from '../components/Ticket'
import { useForm, type FormErrors } from '../components/useForm'

// Same rules as Backend/src/utils/validate.js, which has the final say.
function validate({ email, username, password }: Record<string, string>): FormErrors {
  const errors: FormErrors = {}
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    errors.email = 'Enter a full email address, like name@example.com.'
  }
  if (!/^[a-z0-9_]{3,12}$/i.test(username.trim())) {
    errors.username = 'Use 3 to 12 letters, digits or underscores.'
  }
  if (password.length < 8) errors.password = 'Use at least 8 characters.'
  else if (password.length > 128) errors.password = 'Use at most 128 characters.'
  return errors
}

export function RegisterPage() {
  const { state } = useLocation()
  const { errors, pending, onSubmit } = useForm({
    validate,
    submit: ({ email, username, password }) => register({ email, username, password }),
    toErrors: (err) => {
      if (err.code === 'EMAIL_TAKEN') return { email: 'This email already has an account. Log in instead.' }
      if (err.code === 'USERNAME_TAKEN') return { username: 'This username is taken. Try another one.' }
    },
  })

  return (
    <div className="mx-auto max-w-2xl">
      <PageTitle>Create an account</PageTitle>
      <Ticket
        stub={
          <>
            Have an account?
            <Link to="/login" state={state} className="mt-1 font-semibold text-cobalt underline">
              Log in
            </Link>
          </>
        }
      >
        <form onSubmit={onSubmit} noValidate className="grid gap-5">
          <Field label="Email" name="email" type="email" autoComplete="email" error={errors.email} />
          <Field
            label="Username"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            hint="3 to 12 letters, digits or underscores."
            error={errors.username}
          />
          <Field
            label="Password"
            name="password"
            type="password"
            autoComplete="new-password"
            hint="At least 8 characters."
            error={errors.password}
          />
          <FormError>{errors.form}</FormError>
          <SubmitButton pending={pending}>{pending ? 'Creating account…' : 'Create account'}</SubmitButton>
        </form>
      </Ticket>
    </div>
  )
}
