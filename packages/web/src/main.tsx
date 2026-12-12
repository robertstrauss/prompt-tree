import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import './styles.css'

// signed out (the login lapsed, or the server's secret changed): the page reloads to its sign-in
const f0 = window.fetch.bind(window)
let signingIn = false
window.fetch = async (...a: Parameters<typeof fetch>) => {
  const r = await f0(...a)
  if (r.status === 401 && !signingIn && String(a[0] instanceof Request ? a[0].url : a[0]).includes('/api/')) { signingIn = true; location.reload() }
  return r
}

createRoot(document.getElementById('root')!).render(<App />)
