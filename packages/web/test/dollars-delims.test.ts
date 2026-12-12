import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guardDollars } from '../src/dollars.ts'

test('\\( \\) and \\[ \\] are math, as $ and $$', () => {
  assert.equal(guardDollars('So \\(\\int_0^1 x\\,dx = \\frac{1}{2}\\) here.'), 'So $\\int_0^1 x\\,dx = \\frac{1}{2}$ here.')
  assert.equal(guardDollars('A\n\\[a^2+b^2\\]\nB'), 'A\n\n$$\na^2+b^2\n$$\n\nB')
  assert.equal(guardDollars('code `\\(x\\)` stays'), 'code `\\(x\\)` stays')
})
