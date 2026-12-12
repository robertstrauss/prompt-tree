// Access to the server, as Jupyter does it: the app runs commands and agents on this computer, so a
// page (or any program) needs a secret to use it.
//
// - A token, random at each start (or PT_TOKEN), printed with the address: http://127.0.0.1:4777/?token=…
//   It is also written, readable only by you, to <store>/auth/server.json, for finding it later.
// - Opening the address with the token sets a login cookie and takes the token out of the address bar.
//   The cookie is signed with a secret kept in <store>/auth/cookie_secret (mode 600), so a login lasts
//   across restarts (30 days); it is HttpOnly, SameSite=Strict, and named for the port (cookies are
//   shared between ports of a host).
// - Programs can send `Authorization: token <token>` instead.
// - Without either, every request is refused (401) and a page asks for the token. Failed attempts are
//   slowed. Secrets are compared in constant time.
// - Every request must be addressed to this machine by name (127.0.0.1, localhost, [::1]): a DNS name a
//   site rebinds to 127.0.0.1 is refused, so it can't read or write even with the user's cookie.
// - Pages may not be framed (clickjacking), and the address is never sent as a referrer.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'

const DAYS = 30
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/

function secretFile(dir: string, name: string, make: () => string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const f = join(dir, name)
  if (existsSync(f)) { const s = readFileSync(f, 'utf8').trim(); if (s.length >= 32) return s }
  const s = make()
  writeFileSync(f, s, { mode: 0o600 })
  chmodSync(f, 0o600)
  return s
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export interface Auth {
  token: string
  /** The address to open, token included. */
  url: string
  /** Handles the request if it is not allowed (or is the login itself): true when it answered. */
  gate: (req: IncomingMessage, res: ServerResponse, url: URL) => boolean
}

export function auth(storeDir: string, port: number): Auth {
  const dir = join(storeDir, 'auth')
  const token = process.env.PT_TOKEN && process.env.PT_TOKEN.length >= 16 ? process.env.PT_TOKEN : randomBytes(24).toString('hex')
  const secret = secretFile(dir, 'cookie_secret', () => randomBytes(32).toString('hex'))
  const url = `http://127.0.0.1:${port}/?token=${token}`
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, 'server.json'), JSON.stringify({ url, port, token, pid: process.pid, started: new Date().toISOString() }, null, 2), { mode: 0o600 })
  chmodSync(join(dir, 'server.json'), 0o600)

  const cookieName = `pt-login-${port}`
  const sign = (v: string) => createHmac('sha256', secret).update(v).digest('hex')
  const issue = () => { const exp = String(Date.now() + DAYS * 864e5); return `${exp}.${sign(`login:${exp}`)}` }
  const valid = (c: string | undefined) => {
    if (!c) return false
    const [exp, mac] = c.split('.')
    return !!exp && !!mac && Number(exp) > Date.now() && same(mac, sign(`login:${exp}`))
  }
  const cookieOf = (req: IncomingMessage) => {
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const i = part.indexOf('=')
      if (i > 0 && part.slice(0, i).trim() === cookieName) return decodeURIComponent(part.slice(i + 1).trim())
    }
    return undefined
  }
  const setLogin = (res: ServerResponse) =>
    res.setHeader('set-cookie', `${cookieName}=${issue()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DAYS * 86400}`)
  let slowUntil = 0
  const slow = () => { slowUntil = Date.now() + 1000 }

  const loginPage = (res: ServerResponse, status: number, wrong = false) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(`<!doctype html><meta charset="utf-8"><title>prompt-tree: sign in</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:15px system-ui,sans-serif;background:#f6f5f2;color:#1d1d1f;display:grid;place-items:center;height:100vh;margin:0}
form{background:#fff;border:1px solid #d9d6cf;border-radius:12px;padding:28px 30px;width:min(420px,90vw)}
h1{font-size:17px;margin:0 0 6px}p{color:#6e6e73;font-size:13px;margin:0 0 16px;line-height:1.45}
input{width:100%;box-sizing:border-box;font:13px ui-monospace,monospace;padding:9px 10px;border:1px solid #d9d6cf;border-radius:7px}
button{margin-top:12px;font:inherit;padding:7px 16px;border-radius:7px;border:0;background:#2f6fde;color:#fff;cursor:pointer}
.err{color:#c0392b;font-size:13px;margin-top:10px}code{font-size:12px}</style>
<form method="post" action="/login"><h1>prompt-tree</h1>
<p>This server runs commands and agents on its computer, so it asks for its token. It is printed when it starts
(<code>pnpm pt serve</code>), in the address to open, and kept in <code>auth/server.json</code> in its store.</p>
<input name="token" type="password" autocomplete="current-password" placeholder="token" autofocus>
<button>Sign in</button>${wrong ? '<div class="err">That token is not this server’s.</div>' : ''}</form>`)
  }

  const gate = (req: IncomingMessage, res: ServerResponse, u: URL): boolean => {
    res.setHeader('x-frame-options', 'DENY')
    res.setHeader('content-security-policy', "frame-ancestors 'none'")
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')
    if (!LOCAL_HOST.test(req.headers.host ?? '')) { res.writeHead(403, { 'content-type': 'text/plain' }); res.end('forbidden: not addressed to this machine'); return true }
    // the login form (a plain form post from this page; its origin is checked)
    if (u.pathname === '/login' && req.method === 'POST') {
      const origin = req.headers.origin
      if (origin && origin !== `http://${req.headers.host}`) { res.writeHead(403); res.end(); return true }
      let s = ''
      req.setEncoding('utf8')
      req.on('data', d => { s += d; if (s.length > 4096) req.destroy() })
      req.on('end', () => {
        const t = new URLSearchParams(s).get('token') ?? ''
        const wait = Math.max(0, slowUntil - Date.now())
        setTimeout(() => {
          if (same(t, token)) { setLogin(res); res.writeHead(303, { location: '/' }); res.end() }
          else { slow(); loginPage(res, 401, true) }
        }, wait)
      })
      return true
    }
    // the address with the token: logged in, and the token taken out of the address bar
    const qt = u.searchParams.get('token')
    if (qt !== null && req.method === 'GET') {
      if (same(qt, token)) {
        setLogin(res)
        u.searchParams.delete('token')
        res.writeHead(303, { location: u.pathname + (u.search || '') })
        res.end()
      } else { slow(); loginPage(res, 401, true) }
      return true
    }
    if (valid(cookieOf(req))) return false
    const h = req.headers.authorization
    if (h && /^token\s+/i.test(h) && same(h.replace(/^token\s+/i, '').trim(), token)) return false
    if (u.pathname.startsWith('/api/')) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'not signed in: open the address the server printed (with its token), or reload' }))
      return true
    }
    loginPage(res, 401)
    return true
  }
  return { token, url, gate }
}
