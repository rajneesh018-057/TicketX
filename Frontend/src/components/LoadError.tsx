import type { ApiError } from '../api/client'

/** Shown in place of content that could not be loaded. */
export function LoadError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <div role="alert">
      <p>{error.message}</p>
      <button onClick={onRetry} className="mt-2 cursor-pointer font-medium text-cobalt underline">
        Try again
      </button>
    </div>
  )
}
