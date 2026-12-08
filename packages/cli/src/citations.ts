// Citations as wires (SPEC §14.1): which documents cite which, found locally. A document cites another
// when its reference list (the pages from its last "References" heading on, else its last 40 %) holds
// the other's title, or its DOI. Titles and DOIs come from the Zotero library when there is one (its
// items, with the PDFs they hold, read from a copy of zotero.sqlite), else from the documents' own
// titles. Nothing leaves the machine.
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Graph, Tree } from '../../core/src/mod.ts'
import { zoteroStorage } from './docs.ts'

export interface Work { title: string; doi?: string; pdfs: string[] }
export interface Cite { from: string; to?: string; title: string; how: 'doi' | 'title' }

/** The Zotero library's works (regular items with a title), each with its PDFs' paths. */
let zcache: { mtime: number; works: Work[] } | null = null
export function zoteroWorks(): Work[] {
  const storage = zoteroStorage()
  if (!storage) return []
  const dataDir = dirname(storage), db = join(dataDir, 'zotero.sqlite')
  const mtime = Math.max(statSync(db).mtimeMs, existsSync(db + '-wal') ? statSync(db + '-wal').mtimeMs : 0)
  if (zcache?.mtime === mtime) return zcache.works
  // Zotero keeps its database locked while it runs: read a copy
  const tmp = mkdtempSync(join(tmpdir(), 'pt-zotero-'))
  copyFileSync(db, join(tmp, 'zotero.sqlite'))
  if (existsSync(db + '-wal')) copyFileSync(db + '-wal', join(tmp, 'zotero.sqlite-wal'))
  const d = new DatabaseSync(join(tmp, 'zotero.sqlite'), { readOnly: true })
  try {
    const fields = d.prepare(`select i.itemID id, f.fieldName k, v.value v from items i join itemTypes t using(itemTypeID)
      join itemData using(itemID) join fields f using(fieldID) join itemDataValues v using(valueID)
      where t.typeName not in ('attachment', 'note', 'annotation') and f.fieldName in ('title', 'DOI')`).all() as { id: number; k: string; v: string }[]
    const byId = new Map<number, Work>()
    for (const r of fields) {
      const w = byId.get(r.id) ?? byId.set(r.id, { title: '', pdfs: [] }).get(r.id)!
      if (r.k === 'title') w.title = r.v; else w.doi = r.v
    }
    const atts = d.prepare(`select a.parentItemID p, a.path, i.key from itemAttachments a join items i using(itemID)
      where a.parentItemID is not null and a.contentType = 'application/pdf' and a.path is not null`).all() as { p: number; path: string; key: string }[]
    for (const a of atts) {
      const w = byId.get(a.p)
      if (!w) continue
      w.pdfs.push(a.path.startsWith('storage:') ? join(storage, a.key, a.path.slice(8)) : resolve(a.path))
    }
    zcache = { mtime, works: [...byId.values()].filter(w => w.title) }
    return zcache.works
  } finally { d.close(); rmSync(tmp, { recursive: true, force: true }) }
}

// letters and digits only: line breaks, hyphens ("side-\nchain", "side-chain") and spacing don't matter
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const REFS = /(^|\n)\s*(references|bibliography|works cited|literature cited|references and notes|citations)\s*(\n|$)/i
const textOf = (n: Tree['nodes'] extends Map<string, infer N> ? N : never) =>
  n.content.map(b => (b.t === 'text' ? b.md : '')).join('\n')

/** The citations between the documents (PDF trees) in the store. */
export function citations(trees: Tree[], g: Graph, works = zoteroWorks()): { cites: Cite[]; zotero: boolean } {
  const docs = trees.filter(t => (t.meta.doc as { path?: string; notebook?: boolean } | undefined)?.path && !(t.meta.doc as { notebook?: boolean }).notebook)
  const treeByPath = new Map(docs.map(t => [(t.meta.doc as { path: string }).path, t]))
  // what each document is (its Zotero item's title and DOI, else its own title), and what can be cited
  const workOf = new Map<string, Work>()
  for (const w of works) for (const p of w.pdfs) { const t = treeByPath.get(p); if (t) workOf.set(t.info.id, w) }
  const citable: { w: Work; tree?: Tree; t: string }[] = works.map(w => ({ w, tree: w.pdfs.map(p => treeByPath.get(p)).find(Boolean), t: norm(w.title) }))
  for (const t of docs) if (!workOf.has(t.info.id)) {
    const title = String(t.meta.title ?? '')
    if (title.split(/\s+/).length >= 4) citable.push({ w: { title, pdfs: [] }, tree: t, t: norm(title) })
  }
  const pages = (t: Tree) => {
    const ns = [...t.nodes.values()].sort((a, b) => ((a.content.find(b => b.t === 'page') as { page?: number } | undefined)?.page ?? 0) - ((b.content.find(b => b.t === 'page') as { page?: number } | undefined)?.page ?? 0))
    return ns.map(n => ({ id: n.id, raw: textOf(n) }))
  }
  const first = (t: Tree) => pages(t)[0]?.id
  const cites: Cite[] = []
  for (const t of docs) {
    const ps = pages(t)
    if (!ps.length) continue
    let from = ps.findLastIndex(p => REFS.test(p.raw))
    if (from < 0) from = Math.floor(ps.length * 0.6)
    const region = ps.slice(from).map(p => ({ ...p, n: norm(p.raw), l: p.raw.toLowerCase() }))
    const self = workOf.get(t.info.id)
    const seen = new Set<string>()
    for (const c of citable) {
      if (c.tree === t || c.w === self || (self && c.t === norm(self.title))) continue
      const doi = c.w.doi?.toLowerCase()
      let hit = doi ? region.find(p => p.l.includes(doi)) : undefined
      const how: Cite['how'] = hit ? 'doi' : 'title'
      if (!hit && c.t.length >= 24) hit = region.find(p => p.n.includes(c.t))
      if (!hit) continue
      const fromTurn = g.turnAt(t.info.id, hit.id)
      const to = c.tree && first(c.tree) ? g.turnAt(c.tree.info.id, first(c.tree)!) : undefined
      const key = `${fromTurn}>${to ?? c.w.title}`
      if (!fromTurn || seen.has(key)) continue
      seen.add(key)
      cites.push({ from: fromTurn, ...(to ? { to } : {}), title: c.w.title, how })
    }
  }
  return { cites, zotero: works.length > 0 }
}
