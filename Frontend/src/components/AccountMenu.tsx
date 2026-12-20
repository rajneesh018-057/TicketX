import { useState } from 'react'
import { NavLink, useNavigate } from 'react-router'
import { ApiError } from '../api/client'
import { logout, useSession } from '../auth/session'
import { navLink } from './navLink'

export function AccountMenu() {
  const session = useSession()
  const navigate = useNavigate()
  const [error, setError] = useState('')

  if (session.status === 'loading') return null
  if (session.status === 'guest') {
    return (
      <NavLink to="/login" className={navLink}>
        Log in
      </NavLink>
    )
  }

  async function onLogout() {
    setError('')
    try {
      await logout()
      await navigate('/')
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      setError('You’re still logged in: the server can’t be reached. Try again.')
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-x-4">
      <span className="font-mono text-sm">{session.user.username}</span>
      <button onClick={onLogout} className="cursor-pointer py-1 font-medium text-cobalt underline">
        Log out
      </button>
      <p role="alert" className="basis-full text-right text-sm text-danger empty:hidden">
        {error}
      </p>
    </div>
  )
}
