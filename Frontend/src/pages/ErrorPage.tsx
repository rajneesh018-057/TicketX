import { PageTitle } from '../components/PageTitle'

/** Shown when a page crashes while rendering. React Router logs the error. */
export function ErrorPage() {
  return (
    <main className="mx-auto max-w-5xl px-4 py-16 sm:px-6">
      <PageTitle>This page stopped working</PageTitle>
      <p>
        Reload to try again, or{' '}
        <a href="/" className="font-medium text-cobalt underline">
          go back to all shows
        </a>
        .
      </p>
    </main>
  )
}
