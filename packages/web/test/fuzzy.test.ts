import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fuzzy, rank } from '../src/fuzzy.ts'

test('subsequence matches; non-matches are null', () => {
  assert.ok(fuzzy('orb', 'Plot the orbit'))
  assert.ok(fuzzy('pto', 'Plot the orbit'))
  assert.equal(fuzzy('xyz', 'Plot the orbit'), null)
})
test('closer matches rank higher; scattered letters do not match', () => {
  const r = rank('orbit', ['fourier bits', 'Plot the orbit', 'orbit.py', 'suborbital', 'orbit'], s => s).map(x => x.item)
  assert.deepEqual(r, ['orbit', 'orbit.py', 'Plot the orbit', 'suborbital'])
})
test('initials and compact typos', () => {
  assert.ok(fuzzy('lr', 'Lit review setup'))
  assert.ok(fuzzy('orbt', 'Plot the orbit'))
  assert.equal(fuzzy('ot', 'Plot the orbit with time')?.at.length, 2)
})
test('all words must match', () => {
  assert.ok(fuzzy('plot orbit', 'Plot the orbit'))
  assert.equal(fuzzy('plot energy', 'Plot the orbit'), null)
})
