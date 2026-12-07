import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editedNode, runCode } from '../src/edit.ts'
import type { Node } from '../../core/src/mod.ts'

const n: Node = { id: 'm', parents: ['p'], ts: '2026-01-01T00:00:00.000Z', kind: 'message', role: 'assistant', actor: { provider: 'anthropic' },
  content: [{ t: 'text', md: 'So $E = mc^2$ and\n\n| a | b |\n|---|---|\n| 1 | 2 |' }, { t: 'code', lang: 'python', src: 'print(1)' }] }

test('an edit is a sibling holding the message with that source replaced; the original is untouched', () => {
  const e = editedNode(n, { block: 0, from: 'E = mc^2', to: 'E = mc^3' })
  assert.deepEqual(e.parents, ['p'])
  assert.equal((e.content[0] as any).md, 'So $E = mc^3$ and\n\n| a | b |\n|---|---|\n| 1 | 2 |')
  assert.equal((n.content[0] as any).md.includes('mc^2'), true)
  assert.equal(e.meta!.edit_of, 'm')
  const c = editedNode(n, { block: 1, from: 'print(1)', to: 'print(2)', run: { runtime: 'python', code: 0, out: '2\n', ms: 5 } })
  assert.deepEqual(c.content[1], { t: 'code', lang: 'python', src: 'print(2)', run: { runtime: 'python' }, outputs: [{ t: 'text', md: '2\n' }] })
  assert.throws(() => editedNode(n, { block: 0, from: 'gone', to: 'x' }), /not in the message/)
  assert.throws(() => editedNode(n, { block: 0, from: 'a', to: 'a' }), /nothing changed/)
})

test('code runs with its runtime, output captured', async () => {
  const r = await runCode('python', 'import sys; print(6*7); print("e", file=sys.stderr)')
  assert.equal(r.code, 0)
  assert.match(r.out, /42/)
  await assert.rejects(runCode('cobol', ''), /can't run/)
})
