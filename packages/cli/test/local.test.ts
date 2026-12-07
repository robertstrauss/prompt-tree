import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'

test('a local model reply is written under the turn, with the replay recorded', async () => {
  let seen: any
  const srv = createServer((req, res) => {
    let b = ''
    req.on('data', d => (b += d)).on('end', () => {
      seen = JSON.parse(b)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const t of ['Hel', 'lo']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok))
  process.env.PT_OPENAI_BASE = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1`
  const { startLocalRun } = await import('../src/local.ts')
  const { Store } = await import('../../core/src/mod.ts')
  const store = new Store(mkdtempSync(join(tmpdir(), 'pt-')))
  const t0 = '2026-01-01T00:00:00.000Z'
  store.append('t', [{ e: 'tree', tree: { id: 't', created: t0 } },
    { e: 'node', node: { id: 'a', parents: [], ts: t0, kind: 'message', role: 'user', content: [{ t: 'text', md: 'hi' }] } },
    { e: 'node', node: { id: 'b', parents: ['a'], ts: t0, kind: 'message', role: 'assistant', actor: { provider: 'anthropic' }, content: [{ t: 'thinking', provider: 'anthropic', text: 'x' }, { t: 'text', md: 'yo' }] } }])
  const run = startLocalRun({ store, tree: 't', conv: store.load('t'), anchor: 'b', text: 'again', model: 'custom/m1', turnOf: () => 'turn' })
  const done = await new Promise<any>(ok => run.listeners.add(l => { const e = JSON.parse(l); if (e.type === 'pt_done') ok(e) }))
  srv.close()
  assert.equal(done.turn, 'turn')
  assert.deepEqual(seen.messages, [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' }, { role: 'user', content: 'again' }])
  assert.equal(seen.model, 'm1')
  const nodes = [...store.load('t').nodes.values()]
  const p = nodes.find(n => n.parents[0] === 'b')!, r = nodes.find(n => n.parents[0] === p.id)!
  assert.deepEqual((p.meta!.context_transform as any).changes, ['dropped anthropic thinking'])
  assert.equal(r.content.at(-1)!.t === 'text' && (r.content.at(-1) as any).md, 'Hello')
  assert.equal(r.actor!.model, 'custom/m1')
})
