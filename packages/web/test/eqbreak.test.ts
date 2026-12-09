import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eqChunks, eqRelPieces } from '../src/eqbreak.ts'

test('two equations on a line split at the gap between them, not at their equals signs', () => {
  assert.deepEqual(eqChunks('E = mc^2, \\qquad p = \\frac{h}{\\lambda}'), ['E = mc^2,', 'p = \\frac{h}{\\lambda}'])
  assert.deepEqual(eqChunks('a = 1,\\quad b = 2'), ['a = 1,', 'b = 2'])
  assert.deepEqual(eqChunks('x = y \\\\ z = w'), ['x = y', 'z = w'])
  assert.deepEqual(eqChunks('f(x, y) = x + y'), ['f(x, y) = x + y'])                    // a comma inside a call
  assert.deepEqual(eqChunks('\\left( a, \\quad b \\right) = c'), ['\\left( a, \\quad b \\right) = c'])   // inside brackets
  assert.deepEqual(eqChunks('\\frac{a \\quad b}{c}'), ['\\frac{a \\quad b}{c}'])
})

test('one long equation splits before its relations, each leading its line', () => {
  assert.deepEqual(eqRelPieces('L(W) = -\\frac{1}{n}\\sum_i \\ln p(x_i|W) \\approx K(W) + S'),
    ['L(W)', '= -\\frac{1}{n}\\sum_i \\ln p(x_i|W)', '\\approx K(W) + S'])
  assert.deepEqual(eqRelPieces('\\frac{a = b}{c} = d'), ['\\frac{a = b}{c}', '= d'])
  assert.deepEqual(eqRelPieces('x \\leftarrow y'), ['x \\leftarrow y'])
})
