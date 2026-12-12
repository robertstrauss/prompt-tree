import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auth } from '../src/auth.ts'

test('token gate: refuses without it, signs in with it, refuses other host names', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-auth-'))
  const srv = createServer()
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok))
  const port = (srv.address() as { port: number }).port
  const a = auth(dir, port)
  srv.on('request', (req, res) => { if (!a.gate(req, res, new URL(req.url ?? '/', 'http://x'))) { res.writeHead(200); res.end('ok') } })
  const B = `http://127.0.0.1:${port}`
  try {
    assert.equal((await fetch(`${B}/api/graph`)).status, 401)
    assert.equal((await fetch(`${B}/?token=wrong`, { redirect: 'manual' })).status, 401)
    const r = await fetch(`${B}/?token=${a.token}`, { redirect: 'manual' })
    assert.equal(r.status, 303)
    assert.equal(r.headers.get('location'), '/')
    const cookie = r.headers.get('set-cookie')!
    assert.match(cookie, /HttpOnly/)
    assert.match(cookie, /SameSite=Strict/)
    const c = cookie.split(';')[0]
    assert.equal((await fetch(`${B}/api/graph`, { headers: { cookie: c } })).status, 200)
    assert.equal((await fetch(`${B}/api/graph`, { headers: { authorization: `token ${a.token}` } })).status, 200)
    assert.equal((await fetch(`${B}/api/graph`, { headers: { cookie: `pt-login-${port}=99999999999999.00` } })).status, 401)
    assert.equal((statSync(join(dir, 'auth', 'cookie_secret')).mode & 0o777), 0o600)
    // a DNS name rebound to this machine: refused even with the cookie (http.request, as fetch won't set Host)
    const { request } = await import('node:http')
    const status = await new Promise<number>(ok => request({ host: '127.0.0.1', port, path: '/api/graph', headers: { host: `evil.example:${port}`, cookie: c } }, res => { res.resume(); ok(res.statusCode!) }).end())
    assert.equal(status, 403)
  } finally { srv.close() }
})
