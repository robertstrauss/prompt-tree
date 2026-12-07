import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import type { AddressInfo } from 'node:net'

// a toy embedding: words in the same meaning group share a dimension
const GROUPS = [['cat', 'kitten', 'feline'], ['matrix', 'eigenvalue', 'spectrum'], ['git', 'commit', 'branch']]
const vec = (s: string) => GROUPS.map(g => s.toLowerCase().split(/\W+/).filter(w => g.includes(w)).length + 0.01)

test('semantic search: local embeddings found by meaning, cached by text, merged with exact hits', async () => {
  let calls = 0
  const srv = createServer((req, res) => {
    if (req.url!.endsWith('/models')) return res.end(JSON.stringify({ data: [{ id: 'llama3' }, { id: 'nomic-embed-text' }] }))
    let b = ''
    req.on('data', d => (b += d)).on('end', () => {
      const j = JSON.parse(b); calls++
      assert.equal(j.model, 'nomic-embed-text')
      res.end(JSON.stringify({ data: j.input.map((s: string, index: number) => ({ index, embedding: vec(s) })) }))
    })
  })
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok))
  process.env.PT_OPENAI_BASE = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1`
  process.env.PT_EMBED_MODEL = 'custom/nomic-embed-text'      // not a real Ollama's, if one is running
  try {
  const { Embeddings, embedModel, fuse } = await import('../src/embed.ts')
  const m = (await embedModel())!
  assert.equal(m.id, 'custom/nomic-embed-text')
  const e = new Embeddings(new DatabaseSync(':memory:'))
  const turns = [{ id: 'a', text: 'my kitten sleeps' }, { id: 'b', text: 'eigenvalue of a matrix' }, { id: 'c', text: 'commit to a branch' }]
  e.update(m, turns)
  while (e.progress.done < 3) await new Promise(r => setTimeout(r, 5))
  assert.deepEqual((await e.query(m, 'feline')).map(h => h.id), ['a'])
  assert.deepEqual((await e.query(m, 'spectrum')).map(h => h.id), ['b'])
  const before = calls
  e.update(m, turns)                                     // nothing changed: nothing embedded again
  assert.equal(calls, before)
  assert.equal(e.progress.done, 3)
    assert.deepEqual(fuse(['x', 'y'], ['y', 'z']), ['y', 'x', 'z'])
  } finally { srv.close() }
})
