import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blocks } from '../src/mdblocks.ts'

test('streaming text is cut at blank lines outside code and display math', () => {
  assert.deepEqual(blocks('one\nstill one\n\ntwo\n\n\nthree'), ['one\nstill one', 'two', 'three'])
  assert.deepEqual(blocks('a\n\n```py\nx = 1\n\ny = 2\n```\n\nb'), ['a', '```py\nx = 1\n\ny = 2\n```', 'b'])
  assert.deepEqual(blocks('a\n\n$$\nx\n\ny\n$$\n\nb'), ['a', '$$\nx\n\ny\n$$', 'b'])
  assert.deepEqual(blocks('a\n\n\\[\nx\n\n\\]\nb'), ['a', '\\[\nx\n\n\\]\nb'])
  assert.deepEqual(blocks('$$x$$\n\nb'), ['$$x$$', 'b'])
  // a list item's indented continuation stays with it
  assert.deepEqual(blocks('- item\n\n  more of it\n\nnext'), ['- item\n\n  more of it', 'next'])
  // an unclosed fence (still being written) holds everything after it
  assert.deepEqual(blocks('a\n\n```\ncode\n\nmore'), ['a', '```\ncode\n\nmore'])
})
