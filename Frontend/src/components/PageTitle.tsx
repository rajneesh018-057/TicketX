import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router'

// The page the browser opened. Focus moves only when the user goes on to another one.
let shownPath = window.location.pathname

/**
 * The page's heading, also used as the browser tab's title. After moving to
 * another page it takes the focus, so screen readers announce the new page and
 * the Tab key continues from its top.
 */
export function PageTitle({ children }: { children: string }) {
  const { pathname } = useLocation()
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    document.title = `${children} · TicketX`
  }, [children])

  useEffect(() => {
    if (pathname === shownPath) return
    shownPath = pathname
    heading.current?.focus({ preventScroll: true })
  }, [pathname])

  return (
    <h1
      ref={heading}
      tabIndex={-1}
      className="mb-6 font-display text-5xl leading-none font-extrabold text-balance outline-none sm:text-6xl"
    >
      {children}
    </h1>
  )
}
