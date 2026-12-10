import { test } from 'node:test'
import assert from 'node:assert/strict'
import { group } from '../src/grouping.ts'
import type { PathNode } from '../src/api.ts'

let k = 0
const n = (role: string, kind: string, content: any[], agent?: string): PathNode =>
  ({ id: `n${k++}`, role, kind, content, ts: '', actor: agent ? { agent } : { provider: 'x' } } as unknown as PathNode)
const turn = () => [
  n('user', 'message', [{ t: 'text', md: 'make a plot' }]),
  n('assistant', 'message', [{ t: 'text', md: 'Let me look first.' }]),
  n('assistant', 'tool_call', [{ t: 'tool_use', id: 'a', name: 'Bash', input: {} }]),
  n('tool', 'tool_result', [{ t: 'tool_result', for: 'a', content: [{ t: 'image', blob: 'x', mime: 'image/png' }] }]),
  n('assistant', 'tool_call', [{ t: 'tool_use', id: 'b', name: 'mcp__pt__show_chart', input: {} }]),
  n('assistant', 'message', [{ t: 'text', md: 'Here it is.' }]),
]
const shape = (items: ReturnType<typeof group>) => items.map(i => (i.type === 'msg' ? (i.node.content[0] as any).md ?? (i.node.content[0] as any).name : `steps:${i.nodes.length}`))

test('unfolded: notes along the way and fetched images show', () => {
  assert.deepEqual(shape(group(turn())), ['make a plot', 'Let me look first.', 'steps:1', undefined, 'mcp__pt__show_chart', 'Here it is.'])
})

test('folded: prompt, what it drew, and the answer; the rest under one ▸', () => {
  assert.deepEqual(shape(group(turn(), true)), ['make a plot', 'steps:3', 'mcp__pt__show_chart', 'Here it is.'])
})

test('folded mid-run: its latest note is the answer so far, the work after it folds', () => {
  assert.deepEqual(shape(group(turn().slice(0, 4), true)), ['make a plot', 'Let me look first.', 'steps:2'])
})

test('folded with no text at all: as unfolded', () => {
  const t = turn().slice(2, 4)
  assert.deepEqual(shape(group(t, true)), shape(group(t)))
})
