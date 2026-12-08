import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mirrorNotes, readWorkspace, writeWorkspace } from '../src/workspace.ts'

test('a workspace keeps its canvas in .prompt-tree/workspace.json', () => {
  const d = mkdtempSync(join(tmpdir(), 'pt-ws-'))
  try {
    assert.equal(readWorkspace(d), null)
    writeWorkspace(d, { open: ['a', 'b'], sidebar: false })
    assert.deepEqual(readWorkspace(d), { v: 1, open: ['a', 'b'], sidebar: false })
    assert.ok(readdirSync(join(d, '.prompt-tree')).includes('README.md'))
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('sticky notes are copied out as markdown, one folder per chat or document', () => {
  const d = mkdtempSync(join(tmpdir(), 'pt-ws-'))
  try {
    const nodes = new Map([
      ['q', { id: 'q', parents: ['p'], role: 'user', content: [{ t: 'text', md: '> the passage\n\nWhat does it mean?' }] }],
      ['a', { id: 'a', parents: ['q'], role: 'assistant', content: [{ t: 'text', md: 'It means this.' }] }],
    ])
    const g = {
      trees: [{ id: 'doc1', title: 'A Paper' }, { id: 's1', title: null }],
      turns: [
        { id: 'doc1/p', tree: 'doc1', group: 'doc1', parent: null, title: 'p. 3 · Results', ts: '2026-01-01T00:00:00Z' },
        { id: 's1/q', tree: 's1', group: 's1', parent: 'doc1/p', first: 'q', last: 'a', title: 'What does it mean?', ts: '2026-01-02T00:00:00Z', sticky: { quote: 'the passage' } },
      ],
    } as any
    assert.equal(mirrorNotes(d, g, () => true, () => ({ nodes }) as any), 1)
    const dir = join(d, '.prompt-tree', 'notes', readdirSync(join(d, '.prompt-tree', 'notes'))[0])
    const md = readFileSync(join(dir, readdirSync(dir)[0]), 'utf8')
    assert.match(md, /on: "A Paper"/)
    assert.match(md, /page: 3/)
    assert.match(md, /\*\*Q:\*\* What does it mean\?/)
    assert.match(md, /\*\*A:\*\* It means this\./)
  } finally { rmSync(d, { recursive: true, force: true }) }
})
