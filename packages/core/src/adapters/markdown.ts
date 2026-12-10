// Markdown notebooks (SPEC §1.4, §7): a .md file whose headings carry times is a column. Each
// timestamped heading starts a section (to the next timestamped heading) and the section is a node,
// chained in file order. A heading's time is written in it (`## 2026-12-05 14:30 Title`, the time
// optional) or in a comment on the next line (`<!-- ts: 2026-12-05T14:30 -->`). Times without a zone
// are local. Text before the first timestamped heading is the file's own and is left alone.
//
// The file is the source of truth: re-importing turns its changes into meta events (a section's new
// text, a section gone, one back, the order), and an edit made in prompt-tree is written into the
// file first (writeSection), then imported. A section's id is its time and how many sections before
// it share that time, so retitling a heading keeps its node.
import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { Event, Node } from '../types.ts'
import type { Store } from '../store.ts'
import { importId } from '../ulid.ts'

export const ADAPTER = 'markdown'
export const treeIdFor = (file: string) => `md_${createHash('sha256').update(file).digest('hex').slice(0, 16)}`

export interface Section { key: string; ts: string; title: string; start: number; end: number; md: string }

const HEAD = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const STAMP = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}(?::\d{2})?))?(?:\s*[-–—:|·]\s*|\s+|$)(.*)$/
const COMMENT = /^\s*<!--\s*ts:\s*([^>]+?)\s*-->\s*$/

/** A written time as an ISO instant (local when it has no zone); undefined when it is not a time. */
function instant(date: string, time?: string): string | undefined {
  const d = new Date(`${date}T${time ? (time.length === 4 ? '0' + time : time) : '00:00'}`)
  return Number.isNaN(+d) ? undefined : d.toISOString()
}
function parseStamp(s: string): string | undefined {
  const m = s.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}(?::\d{2})?))?(.*)$/)
  if (!m) return undefined
  if (m[3] && /^(Z|[+-]\d{2}:?\d{2})$/.test(m[3].trim())) { const d = new Date(s.trim().replace(' ', 'T')); return Number.isNaN(+d) ? undefined : d.toISOString() }
  return instant(m[1], m[2])
}

/** The timestamped sections of a notebook, in file order (line ranges are [start, end)). */
export function sections(text: string): Section[] {
  const lines = text.split('\n')
  const heads: { line: number; ts: string; title: string }[] = []
  let fence = false
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence
    if (fence) return
    const h = l.match(HEAD)
    if (!h) return
    const st = h[2].match(STAMP)
    let ts = st ? instant(st[1], st[2]) : undefined, title = st ? st[3].trim() : h[2]
    if (!ts) { const c = lines[i + 1]?.match(COMMENT); if (c) { ts = parseStamp(c[1]); title = h[2] } }
    if (ts) heads.push({ line: i, ts, title: title || h[2] })
  })
  const seen = new Map<string, number>()
  return heads.map((h, k) => {
    const end = k + 1 < heads.length ? heads[k + 1].line : lines.length
    const n = seen.get(h.ts) ?? 0
    seen.set(h.ts, n + 1)
    return { key: `${h.ts}#${n}`, ts: h.ts, title: h.title, start: h.line, end, md: lines.slice(h.line, end).join('\n').replace(/\s+$/, '') }
  })
}

/** A plain markdown file's parts (opened from a link, no timestamped headings): the text before the first
 *  heading, then each heading to the next. Keys are the heading's text (and how many before share it). */
export function plainSections(text: string): Section[] {
  const lines = text.split('\n')
  const heads: { line: number; title: string }[] = []
  let fence = false
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence
    const h = !fence && l.match(HEAD)
    if (h) heads.push({ line: i, title: h[2] })
  })
  if (!heads.length || heads[0].line > 0) heads.unshift({ line: 0, title: '' })
  const seen = new Map<string, number>()
  return heads.map((h, k) => {
    const end = k + 1 < heads.length ? heads[k + 1].line : lines.length
    const n = seen.get(h.title) ?? 0
    seen.set(h.title, n + 1)
    return { key: h.title ? `h:${h.title}#${n}` : 'top#0', ts: '', title: h.title, start: h.line, end, md: lines.slice(h.line, end).join('\n').replace(/\s+$/, '') }
  }).filter(x => x.md.trim())
}
const isPlainKey = (k: string | null) => !!k && (k.startsWith('h:') || k === 'top#0')
const sectionsFor = (text: string, key: string | null) => (isPlainKey(key) ? plainSections(text) : sections(text))

const nodeId = (file: string, s: { ts: string; key: string }) => importId(s.ts, ADAPTER, `${file}#${s.key}`)

/** Read a notebook into the store, or bring its tree up to date with the file. Returns how many events. */
export function importMarkdown(store: Store, file: string, opts: { plain?: boolean } = { plain: true }): { tree: string; changed: number; sections: number } {
  const text = readFileSync(file, 'utf8')
  const treeId = treeIdFor(file)
  const had = store.hasTree(treeId)
  const was = had ? store.load(treeId) : null
  // a plain markdown file (no timestamped headings): its headings are its parts, all at the time it was first read
  let secs = sections(text)
  const plain = !!(was?.meta.doc as { plain?: boolean } | undefined)?.plain || (!!opts.plain && !secs.length && !had)
  if (plain) { const at = was?.info.created ?? statSync(file).mtime.toISOString(); secs = plainSections(text).map(x => ({ ...x, ts: at })) }
  if (!secs.length && !had) return { tree: treeId, changed: 0, sections: 0 }
  const raw = had ? store.readEvents(treeId).events : []
  const ever = new Map<string, Node>()                    // every node the tree has had, deleted or not
  for (const e of raw) if (e.e === 'node' && !ever.has(e.node.id)) ever.set(e.node.id, e.node)
  const tree = was
  const now = new Date().toISOString(), events: Event[] = []
  const h1 = text.match(/^#\s+(.+)$/m)?.[1]?.trim()
  const title = h1 && !STAMP.test(h1) ? h1 : basename(file).replace(/\.md$/i, '')
  if (!had) events.push({ e: 'tree', tree: { id: treeId, adapter: ADAPTER, uri: file, created: secs[0]?.ts ?? statSync(file).mtime.toISOString() } })
  if (!had || tree!.meta.title !== title) events.push({ e: 'meta', id: treeId, ts: now, set: { title, cwd: dirname(file), doc: { path: file, notebook: !plain, ...(plain ? { plain: true } : {}) } } })

  const want = new Set<string>()
  let prev: string | undefined
  for (const s of secs) {
    const id = nodeId(file, s)
    want.add(id)
    const content: Node['content'] = [{ t: 'text', md: s.md }]
    const cur = tree?.nodes.get(id)
    if (!ever.has(id)) {
      events.push({ e: 'node', node: { id, parents: prev ? [prev] : [], ts: s.ts, kind: 'message', role: 'user', actor: { provider: 'user', agent: 'editor' },
        content, source: { adapter: ADAPTER, uri: file, anchor: s.key }, meta: { md_key: s.key } } })
    } else {
      const set: Record<string, unknown> = {}
      if (!cur) set.deleted = null                         // back in the file
      const was = cur ?? ever.get(id)!
      const md = (was.content.find(b => b.t === 'text') as { md: string } | undefined)?.md
      if (md !== s.md) set.content = content
      // the order: only between sections (a note added in prompt-tree between two stays where it is)
      const p = cur?.parents[0]
      const pIsSection = !p || tree?.nodes.get(p)?.source?.adapter === ADAPTER
      if ((prev ? p !== prev : !!p) && pIsSection) set.parents = prev ? [prev] : []
      if (Object.keys(set).length) events.push({ e: 'meta', id, ts: now, set })
    }
    prev = id
  }
  for (const n of tree?.nodes.values() ?? []) {
    if (n.source?.adapter === ADAPTER && !want.has(n.id)) events.push({ e: 'meta', id: n.id, ts: now, set: { deleted: true } })
  }
  store.append(treeId, events)
  return { tree: treeId, changed: events.length, sections: secs.length }
}

/** Write a section's new text into its file (`md: null` removes it). */
export function writeSection(file: string, key: string, md: string | null): void {
  const text = readFileSync(file, 'utf8')
  const s = sectionsFor(text, key).find(x => x.key === key)
  if (!s) throw new Error('that section is not in the file any more')
  const lines = text.split('\n')
  // the section's lines, its blank lines after it included: the new text, then one blank line before
  // the next section (or the file's final newline)
  const tail = s.end < lines.length || text.endsWith('\n') ? [''] : []
  const repl = md === null ? (s.end < lines.length ? [] : tail) : [...md.replace(/\s+$/, '').split('\n'), ...tail]
  lines.splice(s.start, s.end - s.start, ...repl)
  writeFileSync(file, lines.join('\n'))
}

/** Put a section back after another one (`after` null: before the first), e.g. a delete undone. */
export function insertSection(file: string, after: string | null, md: string): void {
  const text = readFileSync(file, 'utf8')
  const secs = sectionsFor(text, after), lines = text.split('\n')
  let at = after === null ? (secs[0]?.start ?? lines.length) : (secs.find(x => x.key === after)?.end ?? lines.length)
  const atEnd = at === lines.length
  if (atEnd && lines[at - 1] === '' && at > 0) at--      // before the file's final newline
  const before = at > 0 && lines[at - 1].trim() ? [''] : []
  lines.splice(at, 0, ...before, ...md.replace(/\s+$/, '').split('\n'), ...(atEnd ? [] : ['']))
  writeFileSync(file, lines.join('\n'))
}
