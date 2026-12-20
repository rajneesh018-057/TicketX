/** Classes for a NavLink in the header: underlined when it is the current page. */
export const navLink = ({ isActive }: { isActive: boolean }) =>
  `border-b-3 py-1 font-medium ${isActive ? 'border-cobalt' : 'border-transparent hover:border-rule'}`
