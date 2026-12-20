import { useCallback, useEffect, useState } from 'react'
import { ApiError, request } from './client'

type Result<T> = { path: string | null; data?: T; error?: ApiError }
type Load = <R>(path: string, options: { signal: AbortSignal }) => Promise<R>

/**
 * Loads `path` when the component appears and whenever `path` changes.
 * A null path loads nothing. Pass authRequest as `load` for endpoints that need
 * a logged-in user.
 *
 * After a failed reload() the last good data stays available next to the error.
 * setData() replaces the data without a request, e.g. with the result of a POST.
 */
export function useApi<T>(path: string | null, load: Load = request) {
  const [result, setResult] = useState<Result<T>>({ path })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (path === null) return
    const controller = new AbortController()
    load<T>(path, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ path, data })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        if (!(error instanceof ApiError)) throw error
        setResult((last) => ({ path, data: last.path === path ? last.data : undefined, error }))
      },
    )
    return () => controller.abort()
  }, [path, load, attempt])

  const reload = useCallback(() => setAttempt((n) => n + 1), [])
  const setData = useCallback((data: T) => setResult({ path, data }), [path])

  // Right after `path` changes, the stored result still belongs to the old one.
  const current = result.path === path ? result : { data: undefined, error: undefined }
  return { data: current.data, error: current.error, reload, setData }
}
