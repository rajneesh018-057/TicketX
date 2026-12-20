/**
 * Who is logged in.
 *
 * The access token lives only in this module's memory, never in localStorage,
 * so it is gone after a reload. The httpOnly refresh cookie survives, and
 * restoreSession() trades it for a new access token when the app starts.
 */
import { useSyncExternalStore } from 'react'
import { ApiError, request, type RequestOptions } from '../api/client'
import type { Session, User } from '../api/types'

type SessionState =
  | { status: 'loading' } // still asking the server
  | { status: 'guest' }
  | { status: 'user'; user: User }

const RESTORE_RETRY_MS = 5_000

let state: SessionState = { status: 'loading' }
let accessToken: string | null = null
const listeners = new Set<() => void>()

function setState(next: SessionState) {
  state = next
  for (const listener of listeners) listener()
}

function signIn(session: Session) {
  accessToken = session.accessToken
  setState({ status: 'user', user: session.user })
}

function signOut() {
  accessToken = null
  setState({ status: 'guest' })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSession(): SessionState {
  return useSyncExternalStore(subscribe, () => state)
}

// Logging out in one tab logs out the others too.
const channel = new BroadcastChannel('ticketx-session')
channel.onmessage = signOut

/**
 * Runs one cookie-changing request at a time across all open tabs. Each refresh
 * replaces the cookie, so the next one must wait for the new cookie to arrive.
 */
function withCookieLock<T>(run: () => Promise<T>): Promise<T> {
  // Web Locks only exist on HTTPS and localhost. The backend tolerates overlaps anyway.
  return navigator.locks ? navigator.locks.request('ticketx-session', run) : run()
}

const isUnauthorized = (err: unknown) => err instanceof ApiError && err.status === 401

let refreshing: Promise<void> | null = null

/** Gets a new access token. Calls made while one is running share its result. */
function refresh(): Promise<void> {
  refreshing ??= withCookieLock(async () => {
    try {
      signIn(await request<Session>('/api/auth/refresh', { method: 'POST' }))
    } catch (err) {
      if (isUnauthorized(err)) signOut()
      throw err
    }
  }).finally(() => {
    refreshing = null
  })
  return refreshing
}

/** Call once at startup. Keeps trying while the server can't be reached. */
export async function restoreSession(): Promise<void> {
  // Someone may have logged in with the form since the last attempt.
  if (state.status === 'user') return
  try {
    await refresh()
  } catch (err) {
    if (isUnauthorized(err)) return
    if (state.status === 'loading') signOut()
    setTimeout(restoreSession, RESTORE_RETRY_MS)
  }
}

export function login(body: { login: string; password: string }): Promise<void> {
  return withCookieLock(async () => {
    signIn(await request<Session>('/api/auth/login', { method: 'POST', body }))
  })
}

export function register(body: { email: string; username: string; password: string }): Promise<void> {
  return withCookieLock(async () => {
    signIn(await request<Session>('/api/auth/register', { method: 'POST', body }))
  })
}

/** Throws if the server can't be reached: the cookie is still valid then, so the user stays logged in. */
export function logout(): Promise<void> {
  return withCookieLock(async () => {
    await request('/api/auth/logout', { method: 'POST' })
    signOut()
    channel.postMessage('logout')
  })
}

/**
 * request() for endpoints that need a logged-in user. If the access token has
 * expired, it gets a new one and tries once more.
 */
export async function authRequest<T>(path: string, options: Omit<RequestOptions, 'token'> = {}): Promise<T> {
  if (accessToken) {
    try {
      return await request<T>(path, { ...options, token: accessToken })
    } catch (err) {
      if (!isUnauthorized(err)) throw err
    }
  }
  await refresh()
  return request<T>(path, { ...options, token: accessToken ?? undefined })
}
