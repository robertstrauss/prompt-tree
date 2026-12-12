import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guardDollars } from '../src/dollars.ts'

const a = (s: string) => guardDollars(s, { agent: true })

test('an agent\'s bare LaTeX becomes inline math', () => {
  assert.equal(a('The energy is E = \\frac{1}{2} m v^2 here.'), 'The energy is $E = \\frac{1}{2} m v^2$ here.')
  assert.equal(a('so \\alpha_t decays'), 'so $\\alpha_t$ decays')
  assert.equal(a('take \\sum_i x_i over all i.'), 'take $\\sum_i x_i$ over all i.')
  assert.equal(a('where \\nabla f(x) = 0, as before'), 'where $\\nabla f(x) = 0$, as before')
  assert.equal(a('(\\mathbb{R}^n)'), '$(\\mathbb{R}^n)$')
  assert.equal(a('x \\cdot y and \\beta'), '$x \\cdot y$ and $\\beta$')
})

test('nothing else is taken for math', () => {
  for (const s of ['see my_file_name.py and _italic_ text', 'a regex \\d+\\.\\d+ and \\n newlines', 'C:\\Users\\theta\\docs',
    'the \\textbf command', '**bold** and *it*', 'plain text with x_i and y^2', 'escaped \\_ underscore', '`\\alpha` in code']) {
    assert.equal(a(s), s.replace(/(?<!\\)\$/g, '\\$'), s)
  }
  // the article "a" before a symbol is prose
  assert.equal(a('this is a \\theta value'), 'this is a $\\theta$ value')
  // a word next to it ends it
  assert.equal(a('rate \\eta_{lr} times'), 'rate $\\eta_{lr}$ times')
})

test('[ … ] lines are display math when they hold LaTeX', () => {
  assert.equal(a('so\n[\nE = mc^2 \\cdot \\gamma\n]\nend'), 'so\n\n$$\nE = mc^2 \\cdot \\gamma\n$$\n\nend')
  assert.equal(a('[ x = \\frac{1}{2} ]'), '\n$$\nx = \\frac{1}{2}\n$$\n')
  assert.equal(guardDollars('[ x = \\frac{1}{2} ]'), '\n$$\nx = \\frac{1}{2}\n$$\n')     // users too
  assert.equal(a('Also [ \\nabla \\cdot \\mathbf{E} = \\rho ] holds.'), 'Also \n$$\n\\nabla \\cdot \\mathbf{E} = \\rho\n$$\n holds.')
  assert.equal(guardDollars('Also [ \\alpha ] holds.'), 'Also [ \\alpha ] holds.')     // a user's: only a line of its own
  for (const s of ['[ ] a task', '[x] done', '[ see the note ]', '[link](http://x)']) assert.equal(a(s), s)
})

test('a user\'s bare LaTeX stays text', () => {
  assert.equal(guardDollars('The energy is E = \\frac{1}{2} m v^2 here.'), 'The energy is E = \\frac{1}{2} m v^2 here.')
  assert.equal(guardDollars('\\[\\frac{1}{\\]'), '\\[\\frac{1}{\\]')           // not LaTeX KaTeX reads: left
})
