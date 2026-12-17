import { test } from 'node:test'
import assert from 'node:assert/strict'
import { forkSessions } from '../src/items.ts'
import type { Tree } from '../../core/src/mod.ts'

const S = (id: string, ...nodes: string[]) => ({ info: { id }, nodes: new Map(nodes.map(n => [n, {}])) }) as unknown as Tree
const ids = (ts: Tree[]) => ts.map(t => t.info.id)

test('deleting a fork deletes only the sessions that hold nothing else', () => {
  const orig = S('orig', 'a', 'b'), fork = S('fork', 'a', 'x'), mixed = S('mixed', 'a', 'x', 'y', 'c')
  const inX = (n: string) => n === 'x' || n === 'y'
  assert.deepEqual(ids(forkSessions([orig, fork], inX)), ['fork'])
  assert.deepEqual(ids(forkSessions([orig, mixed], inX)), [])          // c is another line, only held here
  assert.deepEqual(ids(forkSessions([fork, orig], inX)), [])           // the chat's original is never deleted
  assert.deepEqual(ids(forkSessions([orig, S('other', 'a', 'b')], inX)), [])   // holds nothing of the fork
})

test('two sessions holding the same outside line are not both deleted', () => {
  const orig = S('orig', 'a'), p = S('p', 'a', 'c', 'x1'), q = S('q', 'a', 'c', 'x2')
  assert.deepEqual(ids(forkSessions([orig, p, q], n => n.startsWith('x'))), ['p'])      // c stays, in q
})
