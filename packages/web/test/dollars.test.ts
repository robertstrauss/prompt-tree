import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guardDollars as g } from '../src/dollars.ts'

test('math stays math', () => {
  for (const s of ['$x$ and $y_i$', 'a $$\\sum_i x_i$$ b', 'so $W_{ij} x_j$.', '($a+b$)']) assert.equal(g(s), s)
  // a line that is only $$…$$ is display math, on lines of its own
  assert.equal(g('then\n$$\\sum_i x_i$$\nok'), 'then\n\n$$\n\\sum_i x_i\n$$\n\nok')
})

test('shell variables, prices and code are not math', () => {
  assert.equal(g('zsh does not word-split $P, so $Q is one word'), 'zsh does not word-split \\$P, so \\$Q is one word')
  assert.equal(g('$HOME/$USER'), '\\$HOME/\\$USER')
  assert.equal(g('costs $5 or $10'), 'costs \\$5 or \\$10')
  assert.equal(g('run `echo $PATH $x$` now'), 'run `echo $PATH $x$` now')
  assert.equal(g('```\nfor p in $P; do kill $p; done\n```'), '```\nfor p in $P; do kill $p; done\n```')
  assert.equal(g('a$b$c'), 'a\\$b\\$c')
})
