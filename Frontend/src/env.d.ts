interface ImportMetaEnv {
  /** Backend address in production, e.g. https://api.example.com. Unset in development. */
  readonly VITE_API_URL?: string
}

// This font package ships no types for its CSS import.
declare module '@fontsource-variable/big-shoulders-display'
