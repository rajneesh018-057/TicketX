import { useEffect, useState } from 'react'
import { request } from '../api/client'
import type { Health } from '../api/types'

const POLL_MS = 15_000

/** Development aid: shows whether the backend, database and Redis are up. */
export function ApiStatus() {
  const [health, setHealth] = useState<Health | 'loading' | 'unreachable'>('loading')

  useEffect(() => {
    const controller = new AbortController()
    const check = async () => {
      try {
        setHealth(await request<Health>('/health', { signal: controller.signal }))
      } catch {
        if (!controller.signal.aborted) setHealth('unreachable')
      }
    }
    void check()
    const timer = setInterval(check, POLL_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [])

  if (health === 'loading') return <p>Checking the backend…</p>
  if (health === 'unreachable') {
    return (
      <p>
        <Dot className="bg-danger" />
        Backend or database not reachable. Run “npm run dev” in Backend.
      </p>
    )
  }
  return (
    <p className="flex flex-wrap gap-x-5">
      <span>
        <Dot className={health.db === 'up' ? 'bg-ok' : 'bg-danger'} />
        Database {health.db}
      </span>
      <span>
        <Dot className={health.redis === 'up' ? 'bg-ok' : 'bg-marigold'} />
        Redis {health.redis}
      </span>
    </p>
  )
}

function Dot({ className }: { className: string }) {
  return <span aria-hidden className={`mr-2 inline-block size-2 rounded-full ${className}`} />
}
