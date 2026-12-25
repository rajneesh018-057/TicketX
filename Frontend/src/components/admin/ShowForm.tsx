import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ApiError } from '../../api/client'
import type { AdminShow, Movie, ShowInput } from '../../api/types'
import { authRequest } from '../../auth/session'
import { formatMoney } from '../../lib/format'
import { Field, FormError, SubmitButton } from '../form'
import { MovieSearch } from './MovieSearch'
import { PictureField } from './PictureField'

// The backend's limits (adminShowService.LIMITS); it checks them again.
const MAX_ROWS = 26
const MAX_SEATS_PER_ROW = 40
const MIN_PRICE = 1
const MAX_PRICE = 50_000
const MAX_DESCRIPTION = 2000
const ROW_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

const TMDB_IMAGE = /^https:\/\/image\.tmdb\.org\//

type Values = {
  title: string
  venue: string
  /** As a datetime-local input holds it: "2027-01-05T18:30", in this browser's time zone. */
  startsAt: string
  /** Rupees, as typed. */
  price: string
  rows: string
  seatsPerRow: string
  description: string
  imageUrl: string | null
  posterUrl: string | null
  tmdbId: number | null
}

type Errors = Partial<Record<keyof Values | 'form', string>>

const pad = (n: number) => String(n).padStart(2, '0')

/** An ISO time as a datetime-local value, in this browser's time zone. */
function toLocalInput(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function initialValues(show?: AdminShow): Values {
  return {
    title: show?.title ?? '',
    venue: show?.venue ?? '',
    startsAt: show ? toLocalInput(show.startsAt) : '',
    price: show ? String(show.priceMinor / 100) : '',
    rows: '8',
    seatsPerRow: '12',
    description: show?.description ?? '',
    imageUrl: show?.imageUrl ?? null,
    posterUrl: show?.posterUrl ?? null,
    tmdbId: show?.tmdbId ?? null,
  }
}

function validate(v: Values, creating: boolean, timeChanged: boolean): Errors {
  const errors: Errors = {}
  if (!v.title.trim()) errors.title = 'Enter the show’s name.'
  if (!v.venue.trim()) errors.venue = 'Enter where it takes place.'
  const start = new Date(v.startsAt)
  if (!v.startsAt || Number.isNaN(start.getTime())) errors.startsAt = 'Choose the date and time.'
  else if ((creating || timeChanged) && start.getTime() <= Date.now()) errors.startsAt = 'Choose a time in the future.'
  const price = Number(v.price)
  if (!v.price || !Number.isFinite(price) || price < MIN_PRICE || price > MAX_PRICE) {
    errors.price = `Enter a price from ₹${MIN_PRICE} to ₹${MAX_PRICE.toLocaleString('en-IN')}.`
  } else if (Math.round(price * 100) !== price * 100) errors.price = 'Use at most 2 decimal places.'
  if (creating) {
    const rows = Number(v.rows)
    const seats = Number(v.seatsPerRow)
    if (!Number.isInteger(rows) || rows < 1 || rows > MAX_ROWS) errors.rows = `1 to ${MAX_ROWS} rows (A–Z).`
    if (!Number.isInteger(seats) || seats < 1 || seats > MAX_SEATS_PER_ROW) errors.seatsPerRow = `1 to ${MAX_SEATS_PER_ROW} seats.`
  }
  return errors
}

function toInput(v: Values): ShowInput {
  return {
    title: v.title.trim(),
    venue: v.venue.trim(),
    startsAt: new Date(v.startsAt).toISOString(),
    priceMinor: Math.round(Number(v.price) * 100),
    imageUrl: v.imageUrl,
    posterUrl: v.posterUrl,
    description: v.description.trim() || null,
    tmdbId: v.tmdbId,
  }
}

/** The fields that differ from the show as it is, so an unchanged past time isn't sent (and refused). */
function changes(input: ShowInput, show: AdminShow): Partial<ShowInput> {
  const out: Partial<ShowInput> = {}
  for (const key of Object.keys(input) as (keyof ShowInput)[]) {
    const before = key === 'startsAt' ? new Date(show.startsAt).toISOString() : show[key]
    if (input[key] !== before) (out as Record<string, unknown>)[key] = input[key]
  }
  return out
}

/** Which field a backend error is about: its messages start with the field's name. */
function fieldOf(err: ApiError): keyof Values | 'form' {
  const map: [string, keyof Values][] = [
    ['title', 'title'],
    ['venue', 'venue'],
    ['startsAt', 'startsAt'],
    ['priceMinor', 'price'],
    ['rows', 'rows'],
    ['seatsPerRow', 'seatsPerRow'],
    ['description', 'description'],
    ['imageUrl', 'imageUrl'],
    ['posterUrl', 'posterUrl'],
  ]
  return map.find(([name]) => err.message.startsWith(name))?.[1] ?? 'form'
}

type ShowFormProps = {
  /** The show being edited; none when creating one. */
  show?: AdminShow
  onSaved: (show: AdminShow) => void
}

/** Creating a show (with its seat layout) or editing one. */
export function ShowForm({ show, onSaved }: ShowFormProps) {
  const creating = !show
  const [values, setValues] = useState(() => initialValues(show))
  const [errors, setErrors] = useState<Errors>({})
  const [pending, setPending] = useState(false)
  const [movieTitle, setMovieTitle] = useState<string>()
  const formRef = useRef<HTMLFormElement>(null)
  const descriptionId = useId()

  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((v) => ({ ...v, [key]: value }))
    // An error stays only until the field it is about is changed.
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e))
  }
  const text = (key: 'title' | 'venue' | 'startsAt' | 'price' | 'rows' | 'seatsPerRow') => ({
    name: key,
    value: values[key],
    error: errors[key],
    onChange: (e: { target: { value: string } }) => set(key, e.target.value),
  })

  function pickMovie(movie: Movie) {
    setValues((v) => ({
      ...v,
      tmdbId: movie.tmdbId,
      posterUrl: movie.posterUrl,
      imageUrl: movie.backdropUrl ?? v.imageUrl,
      description: movie.overview ?? v.description,
      // Keep a name the admin typed ("Interstellar (Re-release)"); fill it in otherwise.
      title: !v.title.trim() || v.title === movieTitle ? movie.title : v.title,
    }))
    setMovieTitle(movie.title)
  }

  function unlinkMovie() {
    setValues((v) => ({
      ...v,
      tmdbId: null,
      posterUrl: v.posterUrl && TMDB_IMAGE.test(v.posterUrl) ? null : v.posterUrl,
      imageUrl: v.imageUrl && TMDB_IMAGE.test(v.imageUrl) ? null : v.imageUrl,
    }))
    setMovieTitle(undefined)
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (pending) return
    const timeChanged = !show || values.startsAt !== toLocalInput(show.startsAt)
    const invalid = validate(values, creating, timeChanged)
    setErrors(invalid)
    if (Object.keys(invalid).length) return focusFirst(invalid)

    const input = toInput(values)
    setPending(true)
    try {
      let saved: AdminShow
      if (show) {
        const body = changes(input, show)
        if (!Object.keys(body).length) return onSaved(show)
        saved = (await authRequest<{ show: AdminShow }>(`/api/admin/shows/${show.id}`, { method: 'PATCH', body })).show
      } else {
        const body = { ...input, rows: Number(values.rows), seatsPerRow: Number(values.seatsPerRow) }
        saved = (await authRequest<{ show: AdminShow }>('/api/admin/shows', { method: 'POST', body })).show
      }
      onSaved(saved)
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      const next = { [fieldOf(err)]: err.message.replace(/^[a-zA-Z]+( \(paise\))?:? /, '') }
      setErrors(next)
      focusFirst(next)
    } finally {
      setPending(false)
    }
  }

  function focusFirst(next: Errors) {
    const first = [...(formRef.current?.elements ?? [])].find(
      (el) => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && next[el.name as keyof Errors],
    )
    if (first instanceof HTMLElement) first.focus()
    else if (next.form) formRef.current?.querySelector<HTMLElement>('[role=alert]')?.focus()
  }

  const rows = Number(values.rows)
  const seatsPerRow = Number(values.seatsPerRow)
  const layoutOk = Number.isInteger(rows) && rows >= 1 && rows <= MAX_ROWS && Number.isInteger(seatsPerRow) && seatsPerRow >= 1 && seatsPerRow <= MAX_SEATS_PER_ROW
  const price = Number(values.price)

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="grid gap-8">
      <Section title="Movie" note="Optional. Picking one fills in the poster, a wide picture and the description from TMDB.">
        {values.tmdbId ? (
          <div className="flex items-center gap-3 rounded border border-rule bg-card p-3">
            {values.posterUrl && <img src={values.posterUrl} alt="" className="aspect-[2/3] w-10 rounded object-cover" />}
            <p className="min-w-0 flex-1">
              Linked to <span className="font-medium">{movieTitle ?? 'a TMDB movie'}</span>{' '}
              <span className="font-mono text-sm text-ink-soft">#{values.tmdbId}</span>
            </p>
            <button type="button" onClick={unlinkMovie} className="cursor-pointer text-sm text-ink-soft underline">
              Unlink
            </button>
          </div>
        ) : null}
        <MovieSearch onPick={pickMovie} />
      </Section>

      <Section title="Details">
        <Field label="Name" maxLength={120} autoComplete="off" {...text('title')} />
        <Field label="Venue" maxLength={120} placeholder="e.g. PVR Screen 1" {...text('venue')} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Date and time"
            type="datetime-local"
            hint={`Your time zone (${Intl.DateTimeFormat().resolvedOptions().timeZone})`}
            {...text('startsAt')}
          />
          <Field
            label="Price per seat (₹)"
            type="number"
            inputMode="decimal"
            min={MIN_PRICE}
            max={MAX_PRICE}
            step="any"
            hint={show && show.sales.confirmedBookings > 0 ? 'Bookings already paid keep their price.' : undefined}
            {...text('price')}
          />
        </div>
        <div>
          <div className="mb-1 flex items-baseline justify-between">
            <label htmlFor={descriptionId} className="font-medium">
              Description
            </label>
            <span className="font-mono text-xs text-ink-soft">
              {values.description.length}/{MAX_DESCRIPTION}
            </span>
          </div>
          <textarea
            id={descriptionId}
            name="description"
            rows={4}
            maxLength={MAX_DESCRIPTION}
            value={values.description}
            aria-invalid={Boolean(errors.description)}
            onChange={(e) => set('description', e.target.value)}
            className="w-full rounded border border-ink-soft bg-card px-3 py-2 aria-invalid:border-danger"
          />
          {errors.description && <p className="mt-1 text-sm text-danger">{errors.description}</p>}
        </div>
      </Section>

      <Section title="Pictures">
        <div className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto]">
          <PictureField
            label="Wide picture"
            shape="wide"
            url={values.imageUrl}
            hint="Across the top of the show page. JPEG, PNG or WebP, up to 5 MB."
            onChange={(url) => set('imageUrl', url)}
          />
          <PictureField
            label="Poster"
            shape="poster"
            url={values.posterUrl}
            hint="Portrait, beside the name."
            onChange={(url) => set('posterUrl', url)}
          />
        </div>
        {(errors.imageUrl || errors.posterUrl) && <p className="text-sm text-danger">{errors.imageUrl ?? errors.posterUrl}</p>}
      </Section>

      {creating && (
        <Section title="Seats" note="Fixed once the show is created: bookings point to these seats.">
          <div className="grid grid-cols-2 gap-4 sm:max-w-sm">
            <Field label="Rows" type="number" inputMode="numeric" min={1} max={MAX_ROWS} {...text('rows')} />
            <Field label="Seats per row" type="number" inputMode="numeric" min={1} max={MAX_SEATS_PER_ROW} {...text('seatsPerRow')} />
          </div>
          <p aria-live="polite" className="font-mono text-sm text-ink-soft">
            {layoutOk &&
              `Rows ${ROW_LETTERS[0]}–${ROW_LETTERS[rows - 1]}, seats 1–${seatsPerRow}: ${rows * seatsPerRow} seats${
                Number.isFinite(price) && price > 0 ? `, up to ${formatMoney(Math.round(price * 100) * rows * seatsPerRow, 'INR')} if all sell` : ''
              }`}
          </p>
        </Section>
      )}

      <div className="grid justify-items-start gap-3">
        <FormError>{errors.form}</FormError>
        <SubmitButton pending={pending}>
          {creating ? (pending ? 'Creating…' : 'Create show') : pending ? 'Saving…' : 'Save changes'}
        </SubmitButton>
      </div>
    </form>
  )
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <fieldset className="grid gap-4 border-t border-rule pt-5">
      <legend className="float-left mb-1 w-full">
        <span className="block font-display text-2xl font-bold">{title}</span>
        {note && <span className="block text-sm text-ink-soft">{note}</span>}
      </legend>
      {children}
    </fieldset>
  )
}
