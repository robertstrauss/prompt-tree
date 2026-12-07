import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: { port: 4778, proxy: { '/api': 'http://127.0.0.1:4777' } },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
})
