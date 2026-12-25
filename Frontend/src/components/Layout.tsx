import { Link, NavLink, Outlet, ScrollRestoration } from 'react-router'
import { useSession } from '../auth/session'
import { AccountMenu } from './AccountMenu'
import { ApiStatus } from './ApiStatus'
import { navLink } from './navLink'

export function Layout() {
  const session = useSession()
  const isAdmin = session.status === 'user' && session.user.role === 'ADMIN'
  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col px-4 sm:px-6">
      <a
        href="#content"
        className="sr-only z-10 rounded bg-cobalt px-4 py-2 font-medium text-white focus:not-sr-only focus:absolute focus:top-2 focus:px-4 focus:py-2"
      >
        Skip to content
      </a>
      <header className="flex flex-wrap items-center gap-x-6 gap-y-2 py-5">
        <Link to="/" className="font-display text-3xl leading-none font-black">
          Ticket<span className="text-cobalt">X</span>
        </Link>
        <nav aria-label="Main" className="order-last flex basis-full items-center gap-5 sm:order-none sm:basis-auto">
          <NavLink to="/" end className={navLink}>
            Shows
          </NavLink>
          <NavLink to="/bookings" className={navLink}>
            My bookings
          </NavLink>
          {isAdmin && (
            <NavLink to="/admin" className={navLink}>
              Admin
            </NavLink>
          )}
        </nav>
        <div className="ml-auto">
          <AccountMenu />
        </div>
      </header>

      <main id="content" tabIndex={-1} className="outline-none flex-1 py-8 sm:py-12">
        <Outlet />
      </main>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-rule py-4 text-sm text-ink-soft">
        <Link to="/about" className="underline hover:text-ink">
          About TicketX
        </Link>
        {import.meta.env.DEV && (
          <span className="font-mono text-xs">
            <ApiStatus />
          </span>
        )}
      </footer>
      <ScrollRestoration />
    </div>
  )
}
