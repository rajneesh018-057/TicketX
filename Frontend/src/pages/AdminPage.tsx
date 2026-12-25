import type { User } from '../api/types'
import { useApi } from '../api/useApi'
import { authRequest } from '../auth/session'
import { LoadError } from '../components/LoadError'
import { Loading } from '../components/Loading'
import { PageTitle } from '../components/PageTitle'

/** The admin area. Show management (create, edit, cancel, sales) arrives in the next tasks of phase 7. */
export function AdminPage() {
  // Asks the server, which checks the role itself: a stale "admin" in this tab gets an error here.
  const { data, error, reload } = useApi<{ user: User }>('/api/admin', authRequest)

  return (
    <>
      <PageTitle>Admin</PageTitle>
      {data ? (
        <p>
          You’re signed in as <span className="font-mono">{data.user.username}</span>, an admin. Managing shows will
          appear here.
        </p>
      ) : error ? (
        <LoadError error={error} onRetry={reload} />
      ) : (
        <Loading>Checking your admin access…</Loading>
      )}
    </>
  )
}
