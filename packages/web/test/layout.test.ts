// A page's figures, tables and equations (layout.ts), on a small synthetic two-column paper
// (fixtures/sparse-routing.tex): page 1 has a plot, a table and two numbered equations; page 2 only prose.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { extractPage } from '../src/layout.ts'

test('finds the figure, the table and the equations, and nothing on a page of prose', async () => {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const data = new Uint8Array(readFileSync(new URL('./fixtures/sparse-routing.pdf', import.meta.url)))
  const doc = await pdfjs.getDocument({ data, verbosity: 0, fontExtraProperties: true }).promise
  const p1 = await extractPage(await doc.getPage(1), pdfjs.OPS)
  const kinds = p1.regions.map(r => r.k).sort()
  assert.deepEqual(kinds, ['eq', 'eq', 'figure', 'table'])
  const fig = p1.regions.find(r => r.k === 'figure')!, tab = p1.regions.find(r => r.k === 'table')!
  assert.ok(fig.x > 0.45 && fig.y > 0.25, 'the figure is in the right column, below the title')
  assert.ok(tab.y > fig.y + fig.h && tab.y + tab.h < 0.64, 'the table stops before the next heading')
  assert.equal(p1.line, 'Sparse Routing in Toy Transformers')
  const p2 = await extractPage(await doc.getPage(2), pdfjs.OPS)
  assert.deepEqual(p2.regions, [])
  assert.equal(p2.line, '4 Limits')
})
