import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, markdown, path, turns } from '../src/mod.ts'

const NB = `# Lab notebook

Some preamble that stays the file's own.

## 2026-12-05 14:30 First run
Setup and results.

### details (no time: part of the section)
more

## Second thoughts
<!-- ts: 2026-12-05T16:00 -->
A comment carries this one's time.

## 2026-12-06 Morning
Last one, a date only.
`

const leafPath = (store: Store, tree: string) => {
  const t = store.load(tree)
  const leaf = [...t.nodes.values()].find(n => !(t.children.get(n.id)?.length))!
  return path(t, leaf.id)
}
const texts = (store: Store, tree: string) => leafPath(store, tree).map(n => (n.content[0] as { md: string }).md.split('\n')[0])

test('markdown: timestamped headings are sections; preamble and untimed headings are not', () => {
  const s = markdown.sections(NB)
  assert.deepEqual(s.map(x => x.title), ['First run', 'Second thoughts', 'Morning'])
  assert.equal(s[0].ts, new Date('2026-12-05T14:30').toISOString())   // local time
  assert.ok(s[0].md.includes('### details'))
  assert.equal(s[1].ts, new Date('2026-12-05T16:00').toISOString())
  assert.equal(markdown.sections('```\n## 2026-12-05 not a heading\n```').length, 0)
})

test('markdown: import, edits in the file, and edits written back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-md-'))
  const store = new Store(join(dir, 'store'))
  const file = join(dir, 'lab.md')
  writeFileSync(file, NB)
  const r = markdown.importMarkdown(store, file)
  assert.equal(r.sections, 3)
  const tree = store.load(r.tree)
  assert.equal(tree.meta.title, 'Lab notebook')
  assert.equal(turns(tree).length, 3)                                  // each section its own card
  assert.equal(markdown.importMarkdown(store, file).changed, 0)       // nothing changed: nothing written

  // the file changes: a section retitled and edited (same node), one removed, one added
  writeFileSync(file, NB.replace('## 2026-12-05 14:30 First run\nSetup and results.', '## 2026-12-05 14:30 First run, redone\nNew results.')
    .replace('## 2026-12-06 Morning\nLast one, a date only.\n', '## 2026-12-07 09:00 Added\nNew.\n'))
  markdown.importMarkdown(store, file)
  assert.deepEqual(texts(store, r.tree), ['## 2026-12-05 14:30 First run, redone', '## Second thoughts', '## 2026-12-07 09:00 Added'])
  assert.equal(store.load(r.tree).nodes.size, 3)

  // an edit made in prompt-tree goes into the file, then comes back in
  const second = leafPath(store, r.tree)[1]
  markdown.writeSection(file, second.meta!.md_key as string, '## Second thoughts\n<!-- ts: 2026-12-05T16:00 -->\nRewritten here.')
  markdown.importMarkdown(store, file)
  assert.ok(readFileSync(file, 'utf8').includes('Rewritten here.\n\n## 2026-12-07 09:00 Added'))
  assert.equal(store.load(r.tree).nodes.get(second.id)?.content[0].t, 'text')
  assert.ok((store.load(r.tree).nodes.get(second.id)!.content[0] as { md: string }).md.endsWith('Rewritten here.'))

  // removed in prompt-tree, then put back
  markdown.writeSection(file, second.meta!.md_key as string, null)
  markdown.importMarkdown(store, file)
  assert.equal(store.load(r.tree).nodes.has(second.id), false)
  const first = leafPath(store, r.tree)[0]
  markdown.insertSection(file, first.meta!.md_key as string, '## Second thoughts\n<!-- ts: 2026-12-05T16:00 -->\nRewritten here.')
  markdown.importMarkdown(store, file)
  assert.deepEqual(leafPath(store, r.tree).map(n => n.id).includes(second.id), true)
  assert.ok(readFileSync(file, 'utf8').startsWith('# Lab notebook\n\nSome preamble'))
})
