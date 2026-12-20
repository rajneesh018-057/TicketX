import { Link } from 'react-router'
import { PageTitle } from '../components/PageTitle'

export function NotFoundPage() {
  return (
    <>
      <PageTitle>Page not found</PageTitle>
      <p>
        The address may be mistyped, or the page has moved.{' '}
        <Link to="/" className="font-medium text-cobalt underline">
          See all shows
        </Link>
      </p>
    </>
  )
}
