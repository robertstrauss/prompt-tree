import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mathRanges } from '../src/mathRanges.ts'

test('math ranges: display, inline, environments; not shell variables or code', () => {
  const s = 'Energy $E = mc^2$ and $$\\int_0^1 x\\,dx$$ then \\[a+b\\] and \\begin{align}x&=1\\end{align}; echo $HOME and $PATH; `$x$`'
  const r = mathRanges(s).map(m => [m.tex, m.display])
  assert.deepEqual(r, [['E = mc^2', false], ['\\int_0^1 x\\,dx', true], ['a+b', true], ['\\begin{align}x&=1\\end{align}', true]])
  assert.deepEqual(mathRanges('costs $5 and $10'), [])
})
