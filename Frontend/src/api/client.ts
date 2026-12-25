// Empty in development: requests go to the Vite server, which forwards them to
// the backend (see vite.config.ts). Set VITE_API_URL when the API is hosted elsewhere.
const BASE_URL: string = import.meta.env.VITE_API_URL ?? ''

/** Any failed request. `code` is the backend's error code, e.g. SEAT_UNAVAILABLE. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH'
  /** Sent as JSON, except a Blob (e.g. a photo), which is sent as is with its own type. */
  body?: unknown
  token?: string
  signal?: AbortSignal
  /** Extra headers, e.g. Idempotency-Key. */
  headers?: Record<string, string>
}

const unreachable = () =>
  new ApiError(0, 'NETWORK', 'Can’t reach the server. Check your connection and try again.')

/**
 * Calls the backend and returns the parsed JSON.
 * Throws ApiError for every failure, except an abort, which is rethrown as is.
 */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, token, signal } = options

  const headers: Record<string, string> = { ...options.headers }
  const raw = body instanceof Blob
  if (body !== undefined) headers['Content-Type'] = raw ? body.type || 'application/octet-stream' : 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`

  let response: Response
  let text: string
  try {
    response = await fetch(BASE_URL + path, {
      method,
      headers,
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      credentials: 'include', // sends the refresh-token cookie to /api/auth
      signal,
    })
    text = await response.text()
  } catch (err) {
    if (signal?.aborted) throw err
    throw unreachable()
  }

  let data: unknown
  try {
    data = text ? JSON.parse(text) : undefined
  } catch {
    // Not our API's JSON, e.g. a proxy's error page.
    throw new ApiError(response.status, 'BAD_RESPONSE', 'The server sent an unexpected response. Try again.')
  }

  if (!response.ok) {
    const error = (data as { error?: { code: string; message: string; details?: unknown } } | undefined)?.error
    // The Vite proxy answers 5xx with an empty body when the backend isn't running.
    if (!error) throw unreachable()
    throw new ApiError(response.status, error.code, error.message, error.details)
  }
  return data as T
}
