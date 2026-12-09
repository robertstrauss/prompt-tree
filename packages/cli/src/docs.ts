// Documents (the canvas's "documents" view): the PDFs under a folder, each a tree whose nodes are its
// pages, one after another. A page node holds the page (path and number, drawn by the browser) and its
// text (for search and for an agent asked about it). Notes and questions branch off a page like any
// turn. The browser reads the PDF (pdf.js) and sends the pages' text; the server stores them.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { markdown, script, ulid, type Event, type Node, type Store } from '../../core/src/mod.ts'

export interface DocFile { path: string; name: string; size: number; mtime: string; tree: string; pages?: number }

const SKIP = new Set(['node_modules', 'Library', 'Applications', '.git', 'dist', 'build', '.venv', 'venv', '__pycache__'])
export const docTreeId = (path: string) => `doc_${createHash('sha256').update(path).digest('hex').slice(0, 16)}`

/** Zotero's attachment folder (its data directory's `storage`), if Zotero is set up here: the data
 *  directory a profile's prefs.js names, else the default ~/Zotero. */
export function zoteroStorage(): string | null {
  const h = homedir(), dirs: string[] = []
  for (const prof of [join(h, 'Library/Application Support/Zotero/Profiles'), join(h, '.zotero/zotero'), join(process.env.APPDATA ?? join(h, 'AppData/Roaming'), 'Zotero/Zotero/Profiles')]) {
    let ps: string[] = []
    try { ps = readdirSync(prof) } catch { continue }
    for (const p of ps) {
      let prefs = ''
      try { prefs = readFileSync(join(prof, p, 'prefs.js'), 'utf8') } catch { continue }
      const m = prefs.match(/user_pref\("extensions\.zotero\.dataDir",\s*"((?:[^"\\]|\\.)*)"\)/)
      if (m && !/user_pref\("extensions\.zotero\.useDataDir",\s*false\)/.test(prefs)) dirs.push(JSON.parse(`"${m[1]}"`))
    }
  }
  dirs.push(join(h, 'Zotero'))
  const d = dirs.find(d => existsSync(join(d, 'zotero.sqlite')) && existsSync(join(d, 'storage')))
  return d ? join(d, 'storage') : null
}

/** A script or other text file (SPEC §17): imported, or brought up to date if it changed since. True if
 *  its tree changed. Big files (over 1 MB) and binary ones are left out. */
const seenScript = new Map<string, number>()
export function syncScript(store: Store, p: string): boolean {
  try {
    const st = statSync(p)
    if (seenScript.get(p) === st.mtimeMs && store.hasTree(script.treeIdFor(p))) return false
    seenScript.set(p, st.mtimeMs)
    if (st.size > 1_000_000 || st.size === 0) return false
    return script.importScript(store, p).changed > 0
  } catch { return false }
}

/** Markdown notebooks under `root` (files with timestamped headings): imported, or brought up to
 *  date when they changed since. Returns how many trees changed. */
const seenMd = new Map<string, number>()
export function syncNotebooks(store: Store, root: string, max = 400, depth = 5, maxScripts = 600): number {
  let changed = 0, n = 0, scripts = 0
  const walk = (d: string, left: number) => {
    let es
    try { es = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      if (n >= max || e.name.startsWith('.')) continue
      const p = join(d, e.name)
      if (e.isDirectory()) { if (left > 0 && !SKIP.has(e.name)) walk(p, left - 1) }
      else if (e.isFile() && /\.md$/i.test(e.name)) {
        try {
          const m = statSync(p).mtimeMs
          if (seenMd.get(p) === m) continue
          seenMd.set(p, m)
          if (statSync(p).size > 4_000_000) continue
          const r = markdown.importMarkdown(store, p)
          if (r.sections) n++
          if (r.changed) changed++
        } catch { /* unreadable */ }
      } else if (e.isFile() && script.isScript(p) && scripts < maxScripts) {
        if (syncScript(store, p)) changed++
        scripts++
      }
    }
  }
  walk(root, depth)
  return changed
}

/** PDFs under `root` (at most `max`, `depth` folders down; hidden and build folders skipped), newest first. */
export function listDocs(store: Store, root: string, max = 400, depth = 5): DocFile[] {
  const out: DocFile[] = []
  const walk = (d: string, left: number) => {
    let es
    try { es = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      if (out.length >= max * 4) return
      if (e.name.startsWith('.')) continue
      const p = join(d, e.name)
      if (e.isDirectory()) { if (left > 0 && !SKIP.has(e.name)) walk(p, left - 1) }
      else if (e.isFile() && /\.pdf$/i.test(e.name)) {
        try {
          const st = statSync(p), tree = docTreeId(p)
          const pages = store.hasTree(tree) ? (store.load(tree).meta.doc as { pages?: number } | undefined)?.pages : undefined
          out.push({ path: p, name: e.name, size: st.size, mtime: st.mtime.toISOString(), tree, ...(pages ? { pages } : {}) })
        } catch { /* gone */ }
      }
    }
  }
  walk(root, depth)
  return out.sort((a, b) => (a.mtime < b.mtime ? 1 : -1)).slice(0, max)
}

/** Store a PDF's pages (their text, in order) as a tree; a no-op when it is already there with as many pages. */
export function importDoc(store: Store, path: string, texts: string[], title?: string, ars?: number[]): { tree: string; added: number } {
  const tree = docTreeId(path)
  const st = statSync(path)
  const had = store.hasTree(tree) ? store.load(tree) : null
  const have = had ? [...had.nodes.values()].filter(n => n.content.some(b => b.t === 'page')).length : 0
  if (had && have >= texts.length) return { tree, added: 0 }
  const t0 = Date.parse(st.mtime.toISOString())
  const events: Event[] = []
  if (!had) events.push({ e: 'tree', tree: { id: tree, adapter: 'pdf', uri: path, created: st.mtime.toISOString() } })
  events.push({ e: 'meta', id: tree, ts: new Date().toISOString(), set: { title: title || basename(path).replace(/\.pdf$/i, ''), cwd: dirname(path), doc: { path, pages: texts.length } } })
  const ids = texts.map((_, i) => ulid(new Date(t0 + i).toISOString(), `${path}#${i + 1}`))
  texts.forEach((text, i) => {
    if (i < have) return
    const ts = new Date(t0 + i).toISOString()
    const node: Node = {
      id: ids[i], parents: i ? [ids[i - 1]] : [], ts, kind: 'message', role: 'user', actor: { provider: 'user', agent: 'editor' },
      content: [{ t: 'page', path, page: i + 1, of: texts.length, ...(ars?.[i] ? { ar: Math.round(ars[i] * 1000) / 1000 } : {}) }, { t: 'text', md: text.trim() }],
      source: { adapter: 'pdf', uri: path, anchor: `page=${i + 1}` },
    }
    events.push({ e: 'node', node })
  })
  store.append(tree, events)
  return { tree, added: texts.length - have }
}

// ---- page layouts (figures, tables, equations found by the browser), kept per PDF ------------------
// One JSON file per PDF under the store's home, valid while the PDF and the analyzer's version are the
// same; pages are added as they are read (only those that come near the screen).
const layoutFile = (home: string, path: string) => join(home, 'layout', `${docTreeId(path)}.json`)
const stampOf = (path: string, v: number) => { const st = statSync(path); return `${st.mtimeMs}:${st.size}:${v}` }
export function readLayout(home: string, path: string, v: number): Record<string, unknown> {
  try {
    const j = JSON.parse(readFileSync(layoutFile(home, path), 'utf8'))
    return j.stamp === stampOf(path, v) ? j.pages ?? {} : {}
  } catch { return {} }
}
export function writeLayout(home: string, path: string, v: number, pages: Record<string, unknown>) {
  const f = layoutFile(home, path), stamp = stampOf(path, v)
  const have = readLayout(home, path, v)
  mkdirSync(dirname(f), { recursive: true })
  writeFileSync(f, JSON.stringify({ stamp, pages: { ...have, ...pages } }))
}

// pages' thumbnails, drawn once by the browser (pdf.js) and kept here as JPEGs: a page drawn before
// shows as a plain image, with no PDF to open or draw. Keyed by the file's path, mtime and size.
export const thumbFile = (home: string, path: string, page: number, w: number) => {
  const st = statSync(path)
  const k = createHash('sha1').update(`${path}|${st.mtimeMs}|${st.size}`).digest('hex').slice(0, 20)
  return join(home, 'thumbs', k.slice(0, 2), `${k}-p${page}-w${w}.jpg`)
}
export function readThumb(home: string, path: string, page: number, w: number): Buffer | null {
  const f = thumbFile(home, path, page, w)
  return existsSync(f) ? readFileSync(f) : null
}
export function writeThumb(home: string, path: string, page: number, w: number, jpeg: Buffer) {
  if (page < 1 || w < 16 || w > 4096) throw new Error('bad page or width')
  const f = thumbFile(home, path, page, w)
  mkdirSync(dirname(f), { recursive: true })
  writeFileSync(f, jpeg)
}
