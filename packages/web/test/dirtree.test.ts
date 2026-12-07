import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commonDir, dirTree, within } from '../src/dirtree.ts'

test('within and commonDir', () => {
  assert.ok(within('/a/b', '/a') && within('/a', '/a/') && !within('/ab', '/a') && within('/x', '') && !within(undefined, '/a'))
  assert.equal(commonDir(['/u/p/x', '/u/p/y/z', '/u/p']), '/u/p')
  assert.equal(commonDir(['/a', '/b']), '/')
})

test('dirTree nests folders, merges stalks, orders columns by folder', () => {
  const { tree, rank, height } = dirTree([
    { group: 'g1', cwd: '/r/a/deep/x', last: '3' },
    { group: 'g2', cwd: '/r/b', last: '4' },
    { group: 'g3', cwd: '/r/a/deep/x', last: '1' },
    { group: 'g4', cwd: '/r', last: '2' },
    { group: 'g5', cwd: '/r/a/y', last: '0' },
  ], '/r')
  assert.equal(tree.name, 'r')
  assert.deepEqual(tree.groups, ['g4'])
  assert.deepEqual(tree.dirs.map(d => d.name), ['b', 'a'])
  const a = tree.dirs[1]
  assert.deepEqual(a.dirs.map(d => d.name), ['deep/x', 'y'])          // the stalk deep → x merged
  assert.equal(height, 2)
  // b (4), then a's chats together (newest 3), then the root's own (2)
  assert.deepEqual([...rank].sort((p, q) => p[1] - q[1]).map(p => p[0]), ['g2', 'g1', 'g3', 'g5', 'g4'])
})
