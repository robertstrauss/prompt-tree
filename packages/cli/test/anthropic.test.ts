import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'

const sse = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`

test('an Anthropic API reply is streamed and written under the turn, replaying Claude Code tool calls safely', async () => {
  let seen: any, headers: any
  const srv = createServer((req, res) => {
    let b = ''
    req.on('data', d => (b += d)).on('end', () => {
      seen = JSON.parse(b); headers = req.headers
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(sse('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 } } }))
      res.write(sse('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }))
      res.write(sse('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } }))
      res.write(sse('content_block_stop', { index: 0 }))
      res.write(sse('content_block_start', { index: 1, content_block: { type: 'text', text: '' } }))
      for (const t of ['Si', 'x']) res.write(sse('content_block_delta', { index: 1, delta: { type: 'text_delta', text: t } }))
      res.write(sse('content_block_stop', { index: 1 }))
      res.write(sse('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }))
      res.end(sse('message_stop', {}))
    })
  })
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok))
  process.env.PT_ANTHROPIC_BASE = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  process.env.ANTHROPIC_API_KEY = 'test-key'
  const { startAnthropicRun } = await import('../src/anthropic.ts')
  const { Store } = await import('../../core/src/mod.ts')
  const store = new Store(mkdtempSync(join(tmpdir(), 'pt-')))
  const t0 = '2026-01-01T00:00:00.000Z'
  store.append('t', [{ e: 'tree', tree: { id: 't', created: t0 } },
    { e: 'node', node: { id: 'a', parents: [], ts: t0, kind: 'message', role: 'user', content: [{ t: 'text', md: 'list files' }] } },
    { e: 'node', node: { id: 'b', parents: ['a'], ts: t0, kind: 'tool_call', role: 'assistant', actor: { provider: 'anthropic' }, content: [{ t: 'tool_use', id: 'tu', name: 'Bash', input: { command: 'ls' } }] } },
    { e: 'node', node: { id: 'c', parents: ['b'], ts: t0, kind: 'tool_result', role: 'user', content: [{ t: 'tool_result', for: 'tu', content: [{ t: 'text', md: 'x.txt' }] }] } },
    { e: 'node', node: { id: 'd', parents: ['c'], ts: t0, kind: 'message', role: 'assistant', actor: { provider: 'anthropic' }, content: [{ t: 'text', md: 'one file' }] } }])
  const events: any[] = []
  const run = startAnthropicRun({ store, tree: 't', conv: store.load('t'), anchor: 'd', text: '3+3?', model: 'anthropic/claude-opus-5-5', turnOf: () => 'turn' })
  const done = await new Promise<any>(ok => run.listeners.add(l => { const e = JSON.parse(l); events.push(e); if (e.type === 'pt_done') ok(e) }))
  srv.close()
  assert.equal(done.error, undefined)
  assert.equal(done.turn, 'turn')
  assert.equal(headers.authorization, 'Bearer test-key')
  assert.equal(seen.model, 'claude-opus-5-5')
  assert.deepEqual(seen.thinking, { type: 'adaptive', display: 'summarized' })
  assert.equal(seen.fallbacks, 'default')
  assert.deepEqual(seen.tools.map((t: any) => t.name), ['Bash'])
  assert.deepEqual(seen.tool_choice, { type: 'none' })
  assert.deepEqual(seen.messages.at(-1), { role: 'user', content: [{ type: 'text', text: '3+3?' }] })
  assert.deepEqual(events.filter(e => e.type === 'pt_text').at(-1).text, 'Six')
  const nodes = [...store.load('t').nodes.values()]
  const p = nodes.find(n => n.parents[0] === 'd')!, r = nodes.find(n => n.parents[0] === p.id)!
  assert.deepEqual(r.content, [{ t: 'thinking', text: 'hmm', provider: 'anthropic' }, { t: 'text', md: 'Six' }])
  assert.equal(r.actor!.model, 'anthropic/claude-opus-5-5')
})
