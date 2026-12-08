import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commonDir, dirTree, within, repoFor } from '../src/dirtree.ts'

test('within and commonDir', () => {
  assert.ok(within('/a/b', '/a') && within('/a', '/a/') && !within('/ab', '/a') && within('/x', '') && !within(undefined, '/a'))
  assert.equal(commonDir(['/u/p/x', '/u/p/y/z', '/u/p']), '/u/p')
  assert.equal(commonDir(['/a', '/b']), '/')
})

test('dirTree with lift: a folder of one document is no folder (Zotero storage/<KEY>/)', () => {
  const S = '/z/storage'
  const { tree, height } = dirTree([
    { group: 'a', cwd: `${S}/AAAA1111`, last: '3' }, { group: 'b', cwd: `${S}/BBBB2222`, last: '2' },
    { group: 'c', cwd: '/z/papers/x', last: '1' }, { group: 'd', cwd: '/z/papers/x', last: '0' },
  ], '/z', true)
  assert.deepEqual(tree.dirs.map(d => d.name).sort(), ['papers/x', 'storage'])
  assert.deepEqual(tree.dirs.find(d => d.name === 'storage')!.groups, ['a', 'b'])
  assert.equal(height, 1)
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

test('repoFor: the repository a chat worked in, else the nearest by path', () => {
  const R = (root: string, groups: string[] = []) => ({ root, groups })
  const repos = [R('/u/a/proj', ['g1']), R('/u/a/other'), R('/u/a/notes/sub')]
  assert.equal(repoFor(repos, 'g1')?.root, '/u/a/proj')
  assert.equal(repoFor(repos, 'x', '/u/a/proj/deep')?.root, '/u/a/proj')      // enclosing
  assert.equal(repoFor(repos, 'x', '/u/a/notes')?.root, '/u/a/notes/sub')     // inside it
  assert.equal(repoFor(repos, 'x', '/z/q'), undefined)
})

test('dirTree with an order: columns follow it, a folder where its first member is', () => {
  const { rank } = dirTree([
    { group: 'a', cwd: '/w/x', last: '9' }, { group: 'b', cwd: '/w/y', last: '8' }, { group: 'c', cwd: '/w/x', last: '7' },
  ], '/w', false, new Map([['b', 0], ['c', 1], ['a', 2]]))
  assert.deepEqual([...rank].sort((p, q) => p[1] - q[1]).map(p => p[0]), ['b', 'c', 'a'])
})
