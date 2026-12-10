import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fuzzy, rank } from '../src/fuzzy.ts'

test('subsequence matches; non-matches are null', () => {
  assert.ok(fuzzy('orb', 'Plot the orbit'))
  assert.ok(fuzzy('pto', 'Plot the orbit'))
  assert.equal(fuzzy('xyz', 'Plot the orbit'), null)
})
test('substring and word starts rank higher', () => {
  const r = rank('orbit', ['fourier bits', 'Plot the orbit', 'orbit.py'], s => s).map(x => x.item)
  assert.deepEqual(r.slice(0, 2).sort(), ['Plot the orbit', 'orbit.py'])
  assert.equal(r.at(-1), 'fourier bits')
})
test('all words must match', () => {
  assert.ok(fuzzy('plot orbit', 'Plot the orbit'))
  assert.equal(fuzzy('plot energy', 'Plot the orbit'), null)
})
