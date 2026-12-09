import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { itemOf, mirrorNotes, readBackNotes, readWorkspace, writeWorkspace } from '../src/workspace.ts'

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

test('the note files are the notes: edited, deleted and new files are read back', () => {
  const d = mkdtempSync(join(tmpdir(), 'pt-ws-'))
  try {
    const nodes = new Map([['n', { id: 'n', parents: ['p'], role: 'user', content: [{ t: 'text', md: '> the passage\n\nMy note.' }] }]])
    const turns: any[] = [
      { id: 'doc1/p', tree: 'doc1', group: 'doc1', parent: null, title: 'p. 3 · Results', preview: 'here the passage is', ts: '2026-01-01T00:00:00Z' },
      { id: 's1/n', tree: 's1', group: 's1', parent: 'doc1/p', first: 'n', last: 'n', title: 'My note.', ts: '2026-01-02T00:00:00Z', sticky: { quote: 'the passage', kind: 'note' } },
    ]
    const g = { trees: [{ id: 'doc1', title: 'A Paper' }, { id: 's1', title: null }], turns } as any
    const conv = () => ({ nodes }) as any
    const did: string[] = []
    const acts = { rewrite: (id: string, p: string) => { did.push(`rewrite ${id} ${JSON.stringify(p)}`) }, dismiss: (id: string) => { did.push(`dismiss ${id}`) },
      create: (on: string, q: string, t: string) => { did.push(`create ${on} ${q} ${t}`); return 'new/x' } }
    mirrorNotes(d, g, () => true, conv)
    assert.equal(readBackNotes(d, g, () => true, acts), false)           // as written: nothing to read back
    const item = join(d, '.prompt-tree', 'notes', itemOf('A Paper', 'doc1')), f = join(item, readdirSync(item)[0])
    writeFileSync(f, readFileSync(f, 'utf8').replace('My note.', 'My note, edited.'))
    assert.equal(readBackNotes(d, g, () => true, acts), true)
    assert.deepEqual(did, ['rewrite s1/n "> the passage\\n\\nMy note, edited."'])
    turns[1] = { ...turns[1] }; nodes.set('n', { ...nodes.get('n')!, content: [{ t: 'text', md: '> the passage\n\nMy note, edited.' }] })
    mirrorNotes(d, g, () => true, conv)                                  // the store has the edit now: written back, in step
    assert.equal(readBackNotes(d, g, () => true, acts), false)
    assert.match(readFileSync(f, 'utf8'), /My note, edited\./)
    did.length = 0; rmSync(f)
    readBackNotes(d, g, () => true, acts)
    assert.deepEqual(did, ['dismiss s1/n'])
    did.length = 0
    mkdirSync(item, { recursive: true })
    writeFileSync(join(item, 'mine.md'), '---\npassage: the passage\npage: 3\n---\nA new one.\n')
    readBackNotes(d, g, () => true, acts)
    assert.ok(did.includes('create doc1/p the passage A new one.'))
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('note files of notes this store does not know are left alone', () => {
  const d = mkdtempSync(join(tmpdir(), 'pt-ws-'))
  try {
    const item = join(d, '.prompt-tree', 'notes', 'someone-elses-abc123')
    mkdirSync(item, { recursive: true })
    writeFileSync(join(item, 'theirs.md'), '---\nkind: note\nid: "other/x"\nsynced: 0\n---\nKeep me.\n')
    mirrorNotes(d, { trees: [], turns: [] } as any, () => true, () => undefined)
    assert.match(readFileSync(join(item, 'theirs.md'), 'utf8'), /Keep me/)
    assert.match(readFileSync(join(d, '.prompt-tree', 'notes', 'index.json'), 'utf8'), /other\/x/)
  } finally { rmSync(d, { recursive: true, force: true }) }
})
