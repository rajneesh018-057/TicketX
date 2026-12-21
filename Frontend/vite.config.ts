import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The backend runs on :4000. In development, Vite forwards /api, /health and
// /socket.io to it, so the browser sees a single origin: no CORS, and the
// refresh-token cookie just works.
// Set BACKEND_URL to use another one, e.g. a backend with a test database.
const BACKEND = process.env.BACKEND_URL ?? 'http://localhost:4000'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': BACKEND,
      '/health': BACKEND,
      // Live seat updates: Socket.IO, over WebSocket.
      '/socket.io': { target: BACKEND, ws: true },
    },
  },
})
