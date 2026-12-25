import { createBrowserRouter } from 'react-router'
import { GuestOnly, RequireAdmin, RequireUser } from './auth/guards'
import { Layout } from './components/Layout'
import { AboutPage } from './pages/AboutPage'
import { AdminPage } from './pages/AdminPage'
import { AdminShowPage, NewShowPage } from './pages/AdminShowPage'
import { BookingsPage } from './pages/BookingsPage'
import { ErrorPage } from './pages/ErrorPage'
import { LoginPage } from './pages/LoginPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { RegisterPage } from './pages/RegisterPage'
import { ShowPage } from './pages/ShowPage'
import { ShowsPage } from './pages/ShowsPage'

export const router = createBrowserRouter([
  {
    element: <Layout />,
    errorElement: <ErrorPage />,
    children: [
      { index: true, element: <ShowsPage /> },
      { path: 'shows/:showId', element: <ShowPage /> },
      { path: 'about', element: <AboutPage /> },
      {
        element: <RequireUser />,
        children: [{ path: 'bookings', element: <BookingsPage /> }],
      },
      {
        element: <RequireAdmin />,
        children: [
          { path: 'admin', element: <AdminPage /> },
          { path: 'admin/shows/new', element: <NewShowPage /> },
          { path: 'admin/shows/:showId', element: <AdminShowPage /> },
        ],
      },
      {
        element: <GuestOnly />,
        children: [
          { path: 'login', element: <LoginPage /> },
          { path: 'register', element: <RegisterPage /> },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
])
