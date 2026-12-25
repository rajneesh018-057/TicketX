import { PageTitle } from '../components/PageTitle'

/** What TicketX is, and the credits TMDB's terms ask for. */
export function AboutPage() {
  return (
    <>
      <PageTitle>About TicketX</PageTitle>
      <div className="max-w-prose space-y-4 leading-relaxed">
        <p>
          TicketX is a ticket booking project: seats you pick are held for you for a few minutes, everyone watching a
          show sees seats fill up live, and paying confirms your booking.
        </p>
        <p>Payments run in test mode. No real money is taken.</p>
      </div>

      <h2 className="mt-12 mb-4 font-display text-3xl font-bold">Credits</h2>
      <div className="flex max-w-prose flex-col gap-4 sm:flex-row sm:items-center sm:gap-6">
        <a href="https://www.themoviedb.org/" className="shrink-0" aria-label="The Movie Database (TMDB)">
          <img src="/tmdb-logo.svg" alt="TMDB" width="130" height="17" className="h-[17px] w-[130px]" />
        </a>
        <p className="text-sm text-ink-soft">
          Movie posters, backdrops and overviews come from The Movie Database (TMDB). This product uses the TMDB API
          but is not endorsed or certified by TMDB.
        </p>
      </div>
    </>
  )
}
