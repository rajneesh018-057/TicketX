/** Shown while content loads, but only once that takes noticeably long. */
export function Loading({ children }: { children: string }) {
  return (
    <p role="status" className="appear-late">
      {children}
    </p>
  )
}
