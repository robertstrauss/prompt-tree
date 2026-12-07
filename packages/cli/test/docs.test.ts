import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, turns, graph } from '../../core/src/mod.ts'
import { docTreeId, importDoc, listDocs } from '../src/docs.ts'

test('documents: PDFs under a folder; pages become a chain of turns titled by their text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-docs-'))
  mkdirSync(join(dir, 'papers')); mkdirSync(join(dir, 'node_modules'))
  const pdf = join(dir, 'papers', 'Paper.pdf')
  writeFileSync(pdf, '%PDF-1.4\n'); writeFileSync(join(dir, 'node_modules', 'x.pdf'), '%PDF-1.4\n')
  const store = new Store(join(dir, 'store'))
  assert.deepEqual(listDocs(store, dir).map(d => d.name), ['Paper.pdf'])          // build folders skipped
  assert.equal(listDocs(store, dir)[0].pages, undefined)                            // not read yet

  assert.equal(importDoc(store, pdf, ['Intro\nwords', 'Methods'], 'A paper').added, 2)
  assert.equal(importDoc(store, pdf, ['Intro\nwords', 'Methods']).added, 0)         // already there
  assert.equal(listDocs(store, dir)[0].pages, 2)
  const t = store.load(docTreeId(pdf))
  const ts = turns(t)
  assert.deepEqual(ts.map(x => x.title), ['p. 1 · Intro words', 'p. 2 · Methods'])
  assert.equal(ts[1].parent, ts[0].id)
  assert.deepEqual(ts[0].visuals, [{ k: 'page', node: ts[0].first, path: pdf, page: 1 }])
  const gt = graph([t]).trees[0]
  assert.equal(gt.doc, true); assert.equal(gt.title, 'A paper'); assert.equal(gt.cwd, join(dir, 'papers'))
})
