import { useId, useRef, useState } from 'react'
import { ApiError } from '../../api/client'
import { authRequest } from '../../auth/session'

// Same limits as the backend (SHOW_IMAGE_MAX_BYTES and the types it recognises), which checks again.
const MAX_BYTES = 5 * 1024 * 1024
const TYPES = ['image/jpeg', 'image/png', 'image/webp']

type PictureFieldProps = {
  label: string
  hint: string
  url: string | null
  shape: 'wide' | 'poster'
  onChange: (url: string | null) => void
}

/** A show's picture: shows it, uploads a new one (to Supabase Storage, through our API), or removes it. */
export function PictureField({ label, hint, url, shape, onChange }: PictureFieldProps) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function upload(file: File) {
    setError('')
    if (!TYPES.includes(file.type)) return setError('Choose a JPEG, PNG or WebP image.')
    if (file.size > MAX_BYTES) return setError('That image is over 5 MB. Choose a smaller one.')
    setBusy(true)
    try {
      // Read it first: a file moved or locked since it was picked fails here, with a clearer message than the upload's.
      let photo: Blob
      try {
        photo = new Blob([await file.arrayBuffer()], { type: file.type })
      } catch {
        return setError('Couldn’t read that file. Choose it again.')
      }
      const { url } = await authRequest<{ url: string }>('/api/admin/show-images', { method: 'POST', body: photo })
      onChange(url)
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      setError(err.message)
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  const box = shape === 'wide' ? 'aspect-[16/9] w-full max-w-xs' : 'aspect-[2/3] w-24'
  return (
    <div>
      <p id={`${id}-label`} className="mb-1 font-medium">
        {label}
      </p>
      <div className="grid justify-items-start gap-2">
        {url ? (
          <img src={url} alt={`${label}, as it is now`} className={`${box} rounded bg-paper object-cover`} />
        ) : (
          <div className={`${box} grid place-items-center rounded border-2 border-dashed border-rule text-sm text-ink-soft`}>
            None
          </div>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <label
            className="cursor-pointer font-medium text-cobalt underline has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-cobalt"
            aria-disabled={busy}
          >
            {busy ? 'Uploading…' : url ? 'Upload another' : 'Upload a photo'}
            <input
              ref={input}
              type="file"
              accept={TYPES.join(',')}
              disabled={busy}
              aria-describedby={`${id}-hint ${id}-error`}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) upload(file)
              }}
              className="sr-only"
            />
          </label>
          {url && !busy && (
            <button type="button" onClick={() => onChange(null)} className="cursor-pointer text-ink-soft underline">
              Remove
            </button>
          )}
        </div>
      </div>
      <p id={`${id}-hint`} className="mt-1 text-sm text-ink-soft">
        {hint}
      </p>
      <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-danger empty:hidden">
        {error}
      </p>
    </div>
  )
}
