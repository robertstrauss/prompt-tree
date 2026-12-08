import { test } from 'node:test'
import assert from 'node:assert/strict'
import { match, tidy } from '../src/eqocr.ts'

test('MinerU spacing is tightened', () => {
  assert.equal(tidy('\\mathcal {L} (\\theta) = \\sum_ {i = 1} ^ {N} x _ {i}'), '\\mathcal{L} (\\theta) = \\sum_{i = 1}^{N} x_{i}')
})

test('the equation asked for is the one its box overlaps most', () => {
  const eqs = [{ box: [0.17, 0.43, 0.32, 0.04] as [number, number, number, number], latex: 'a' }, { box: [0.14, 0.52, 0.35, 0.04] as [number, number, number, number], latex: 'b' }]
  assert.equal(match(eqs, [0.1368, 0.5233, 0.3144, 0.0449])?.latex, 'b')
  assert.equal(match(eqs, [0.1696, 0.4351, 0.3249, 0.0446])?.latex, 'a')
  assert.equal(match(eqs, [0.1, 0.9, 0.2, 0.03]), undefined)
})
