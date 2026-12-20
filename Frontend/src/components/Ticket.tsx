import type { ReactNode } from 'react'

const stubTones = {
  default: '',
  /** Seats reserved but not paid for. */
  hold: 'bg-marigold',
  /** The whole ticket is a link: the stub lights up on hover and keyboard focus. */
  link: 'transition-colors group-hover:bg-cobalt group-hover:text-white group-focus-within:bg-cobalt group-focus-within:text-white',
}

type TicketProps = {
  children: ReactNode
  /** Content of the tear-off part on the right. */
  stub: ReactNode
  tone?: keyof typeof stubTones
}

/** A card shaped like a paper ticket, with a perforated tear-off stub. */
export function Ticket({ children, stub, tone = 'default' }: TicketProps) {
  return (
    <article className="ticket group relative">
      <div className="p-5 sm:p-6">{children}</div>
      <div
        className={`ticket-stub flex flex-col justify-center px-2 py-3 text-center font-mono text-sm sm:p-5 ${stubTones[tone]}`}
      >
        {stub}
      </div>
    </article>
  )
}
