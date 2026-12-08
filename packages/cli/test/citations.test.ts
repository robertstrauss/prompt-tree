import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, graph } from '../../core/src/mod.ts'
import { importDoc } from '../src/docs.ts'
import { citations } from '../src/citations.ts'

test('citations: a reference list naming another document by title or DOI is a wire to it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-cite-'))
  const store = new Store(join(dir, 'store'))
  const pdf = (n: string) => { const p = join(dir, n); writeFileSync(p, '%PDF-1.4\n'); return p }
  const a = pdf('a.pdf'), b = pdf('b.pdf'), c = pdf('c.pdf')
  importDoc(store, a, ['Rotamer packing as an Ising problem\nWe build on [1, 2].', 'More text.',
    'References\n[1] Q. Author. Simulated annealing for protein side-  \nchain placement. J. Chem. 2020.\n[2] doi:10.1000/XYZ.42'], 'Rotamer packing as an Ising problem')
  importDoc(store, b, ['Simulated annealing for protein side-chain placement', 'body'], 'Simulated annealing for protein side-chain placement')
  importDoc(store, c, ['Untitled', 'body'], 'scan')
  const trees = store.treeIds().map(id => store.load(id))
  const g = graph(trees)
  const works = [
    { title: 'Rotamer packing as an Ising problem', pdfs: [a] },
    { title: 'Simulated annealing for protein side-chain placement', pdfs: [b] },
    { title: 'Short', doi: '10.1000/xyz.42', pdfs: [c] },             // matched by its DOI
    { title: 'A paper in the library without its PDF here at all', pdfs: [] },
  ]
  const { cites } = citations(trees, g, works)
  const turnOf = (p: string, page: number) => g.turns.find(t => t.group === trees.find(x => (x.meta.doc as any)?.path === p)!.info.id && t.title.startsWith(page === 1 ? '' : 'p.'))
  assert.equal(cites.length, 2)
  assert.deepEqual(cites.map(c => c.how).sort(), ['doi', 'title'])
  const toB = cites.find(c => c.how === 'title')!
  assert.match(toB.from, /\//)                                       // from the page holding the reference list
  assert.equal(g.turns.find(t => t.id === toB.from)?.title.startsWith('p. 3'), true)
  assert.equal(g.turns.find(t => t.id === toB.to)?.group, trees.find(x => (x.meta.doc as any)?.path === b)!.info.id)
  void turnOf
})
