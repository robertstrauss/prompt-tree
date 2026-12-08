// What a seeded prompt shows (SPEC §3.3): the document it carried as one line, the question alone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seedInfo, seedPrompt, splitSeed, stickyPrompt, stickyQuestion, stickyQuote, oneLine } from '../src/turns.ts'

test('a document ask: its document, page count and selection; the question alone', () => {
  const md = seedPrompt('--- page 1 ---\nall the text', stickyPrompt('a passage\nof two lines', 'What does it mean?'),
    'The document "Rotamers as Ising" (/x/y.pdf, 3 pages), which the user is reading; the question is about page 2. Its text follows.')
  assert.deepEqual(seedInfo(splitSeed(md).seed!), { doc: { title: 'Rotamers as Ising', notebook: false, pages: 3, page: 2 } })
  assert.equal(stickyQuestion(md), 'What does it mean?')
  assert.equal(stickyQuote(md), 'a passage\nof two lines')
  assert.ok(!oneLine(md, 140).includes('all the text'))
})

test('a conversation seed is not a document', () => {
  assert.deepEqual(seedInfo('The conversation so far, from another model or edited by the user. Continue from it.\n\nuser: hi'), {})
})
