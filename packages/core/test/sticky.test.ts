import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildTree, stickyPrompt, stickyQuestion, turnIndex } from '../src/mod.ts'

test('a sticky note: its prompt quotes the passage; its turn carries the quote and takes the question as title', () => {
  const p = stickyPrompt('line one\nline two', 'Why?')
  assert.equal(p, '> line one\n> line two\n\nWhy?')
  assert.equal(stickyQuestion(p), 'Why?')
  const t0 = '2026-01-01T00:00:00.000Z', t1 = '2026-01-01T00:01:00.000Z'
  const tree = buildTree([
    { e: 'tree', tree: { id: 't', created: t0 } },
    { e: 'node', node: { id: 'a', parents: [], ts: t0, kind: 'message', role: 'user', content: [{ t: 'text', md: 'hi' }] } },
    { e: 'node', node: { id: 'b', parents: ['a'], ts: t0, kind: 'message', role: 'assistant', content: [{ t: 'text', md: 'line one\nline two' }] } },
    { e: 'node', node: { id: 'c', parents: ['b'], ts: t1, kind: 'message', role: 'user', content: [{ t: 'text', md: p }] } },
    { e: 'meta', id: 'c', ts: t1, set: { sticky: { quote: 'line one\nline two' } } },
  ], 't')
  const s = turnIndex(tree).turns.find(x => x.first === 'c')!
  assert.deepEqual(s.sticky, { quote: 'line one\nline two' })
  assert.equal(s.title, 'Why?')
})
