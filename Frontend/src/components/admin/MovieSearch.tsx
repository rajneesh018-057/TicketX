import { useId, useState } from 'react'
import { ApiError } from '../../api/client'
import type { Movie } from '../../api/types'
import { authRequest } from '../../auth/session'

/**
 * Finds a movie on TMDB (through our API) and hands the chosen one to onPick.
 * Not a <form>: it sits inside the show form, so Enter searches here instead of saving the show.
 */
export function MovieSearch({ onPick }: { onPick: (movie: Movie) => void }) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [movies, setMovies] = useState<Movie[]>()
  const [searched, setSearched] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function search() {
    const q = query.trim()
    if (!q || busy) return
    setBusy(true)
    setError('')
    try {
      const { movies } = await authRequest<{ movies: Movie[] }>(`/api/admin/movies/search?q=${encodeURIComponent(q)}`)
      setMovies(movies)
      setSearched(q)
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium">
        Find the movie
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          type="search"
          value={query}
          maxLength={100}
          placeholder="e.g. Interstellar"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              search()
            }
          }}
          className="min-w-0 flex-1 rounded border border-ink-soft bg-card px-3 py-2"
        />
        <button
          type="button"
          onClick={search}
          aria-disabled={busy}
          className="cursor-pointer rounded border-2 border-cobalt px-4 py-1.5 font-medium text-cobalt hover:bg-cobalt hover:text-white aria-disabled:opacity-60"
        >
          {busy ? 'Searching…' : 'Search'}
        </button>
      </div>
      <p role="alert" className="mt-1 text-sm text-danger empty:hidden">
        {error}
      </p>
      <div role="status" className="mt-1 text-sm text-ink-soft">
        {movies && movies.length === 0 && `No movies found for “${searched}”.`}
      </div>
      {movies && movies.length > 0 && (
        <ul aria-label={`Movies matching ${searched}`} className="mt-2 grid max-h-80 gap-1 overflow-y-auto rounded border border-rule bg-card p-1">
          {movies.map((movie) => (
            <li key={movie.tmdbId}>
              <button
                type="button"
                onClick={() => {
                  onPick(movie)
                  setMovies(undefined)
                  setQuery('')
                }}
                className="flex w-full cursor-pointer items-center gap-3 rounded p-1.5 text-left hover:bg-paper"
              >
                {movie.posterUrl ? (
                  <img src={movie.posterUrl} alt="" loading="lazy" className="aspect-[2/3] w-9 shrink-0 rounded object-cover" />
                ) : (
                  <span aria-hidden className="aspect-[2/3] w-9 shrink-0 rounded border border-dashed border-rule" />
                )}
                <span className="min-w-0">
                  <span className="block font-medium">
                    {movie.title} {movie.year && <span className="font-mono text-sm text-ink-soft">({movie.year})</span>}
                  </span>
                  <span className="line-clamp-1 text-sm text-ink-soft">{movie.overview ?? 'No description'}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
