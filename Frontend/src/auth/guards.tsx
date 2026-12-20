import { Navigate, Outlet, useLocation } from 'react-router'
import { Loading } from '../components/Loading'
import { useSession } from './session'

/** Routes that need a logged-in user. Others go to the log-in page and come back afterwards. */
export function RequireUser() {
  const session = useSession()
  const location = useLocation()
  if (session.status === 'loading') return <Loading>Loading…</Loading>
  if (session.status === 'guest') {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  }
  return <Outlet />
}

/** Log-in and sign-up pages. Logged-in users continue to the page they came for. */
export function GuestOnly() {
  const session = useSession()
  const location = useLocation()
  if (session.status === 'loading') return <Loading>Loading…</Loading>
  if (session.status === 'user') {
    const from = (location.state as { from?: string } | null)?.from
    return <Navigate to={from ?? '/'} replace />
  }
  return <Outlet />
}
