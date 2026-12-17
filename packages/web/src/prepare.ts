// What the canvas draws, from the graph and the view settings: agent sessions shown or not, turns
// before a context compaction folded away, search states, and each card's height. Pure.
import type { GraphTree, GraphTurn } from '../../core/src/forest.ts'
import { mainLine } from '../../core/src/mainline.ts'
import { visualKind, type Settings } from './settings.ts'
import type { PageLayout, Region } from './layout.ts'

/** A region of a document's page (a figure, a table, an equation; `wait` while the page is not read
 *  yet), drawn from the PDF: what a page's card shows instead of the whole page. */
export interface Crop { k: 'crop'; node: string; path: string; page: number; region: Region['k'] | 'wait'; r: Region; ar: number; pw: number }
export type PVisual = GraphTurn['visuals'][number] | Crop
const isEq = (v: PVisual) => v.k === 'eq' || (v.k === 'crop' && v.region === 'eq')
/** Short: an equation, or code of a few lines (a command): stacked at its own height, not a whole box. */
export const isSmall = (v: PVisual) => isEq(v) || (v.k === 'code' && v.src.trimEnd().split('\n').length <= SHORT_CODE)
const SHORT_CODE = 6
const isGraphic = (v: PVisual) => GRAPHIC.has(v.k) || (v.k === 'crop' && v.region !== 'eq' && v.region !== 'wait')
/** An equation crop's width: its print size at 1.5 px a point (about the chat's type), at most the box. */
export const eqCropW = (v: Crop, width: number) => Math.min(width - 30, Math.round(v.r.w * v.pw * 1.5))

export type State = 'normal' | 'hit' | 'path' | 'deadhead' | 'dead' | 'auto'

export interface Item extends GraphTurn {
  h: number
  gap?: number
  /** the visuals the card previews (kinds chosen in the settings; `visuals` keeps all, for the hover gallery) */
  vis: PVisual[]
  state: State
  /** it carries on its parent's line (mainline.ts): drawn in its lane */
  main?: boolean
  /** a folded compaction: the title of the first turn folded into it (names a chat with no title) */
  began?: string
  /** a compaction with folded turns above it (`+ expand`), or one expanded (`− collapse`) */
  fold?: 'folded' | 'expanded'
}

const GRAPHIC = new Set(['image', 'widget', 'fence', 'page'])

export const CARD = { w: 524, line: 34, meta: 18, visual: 236, thin: 6, thinGap: 4 }

/** Rough rendered width of TeX at the previews' 15px (a command is one glyph; braces, scripts' marks none). */
const texW = (tex: string) => tex.replace(/\\(left|right|big|Big|bigg|Bigg|displaystyle|mathrm|mathbf|mathit|operatorname|text|quad|,|;|!)/g, '')
  .replace(/\\[a-zA-Z]+/g, 'x').replace(/[{}^_&\s]/g, '').length * 8.5

/** An equation's rows when stacked at `avail` px: its own lines, each broken at relations and
 *  operators wherever it is wider than the box (EqView renders it so). */
export function eqRows(tex: string, avail: number): number {
  return tex.split(/\\\\/).reduce((n, l) => n + Math.max(1, Math.ceil(texW(l) / avail)), 0)
}

/** Room a box `width` wide gives a visual (box plus its 12px margins): images and widgets get the
 *  full height (236 on a card); an equation, a short markdown file or a file chip only what they need. */
export function visualH(v: PVisual, width: number = CARD.w): number {
  const full = Math.round(Math.min(CARD.visual, width * 0.58))
  switch (v.k) {
    case 'eq': {
      const tall = /\\(frac|dfrac|sum|int|prod|oint|binom|begin\{[pbvBV]?matrix|overbrace|underbrace)/.test(v.tex) ? 16 : 0
      return Math.min(full, 12 + 4 + eqRows(v.tex, width - 48) * (26 + tall))
    }
    case 'md': {
      const lines = v.text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / (width / 6.7))), 0)
      return Math.min(full, 12 + 30 + lines * 18)
    }
    case 'table': case 'code': {
      const t = v.k === 'table' ? v.md : v.src
      return Math.min(full, 12 + 16 + t.split('\n').length * (v.k === 'table' ? 25 : 17))
    }
    case 'file': return 12 + 34
    case 'page': return 12 + Math.round((width - 30) * (v.ar ?? 1.294))   // the page's own shape, at the card's width
    case 'crop': return v.region === 'wait' ? 12 + full
      : v.region === 'eq' ? 12 + Math.min(full, Math.round(eqCropW(v, width) * v.ar) + 10)
      : 12 + Math.min(full, Math.round((width - 30) * v.ar))
    default: return full
  }
}

/** What a preview box `width` wide shows, and its height (with margins): its first visual, or, when
 *  that is an equation, as many of the turn's equations as fit the usual visual height, one under
 *  another (each is short, so several fit where one image would go). */
export function previewOf(vis: PVisual[], width: number = CARD.w): { shown: PVisual[]; h: number; hs: number[]; grid?: number } {
  if (!vis.length) return { shown: [], h: 0, hs: [] }
  // several graphics: tiled, cropped to fill their cells, in up to a square of the box's width (two
  // side by side; three as one tall and two stacked; four in a 2×2); more than four would make each small
  const g = vis.filter(isGraphic)
  if (g.length >= 2) {
    const n = Math.min(4, g.length), w = width - 2
    const h = 12 + Math.round(n === 2 ? w / 2 : n === 3 ? w * 2 / 3 : w)
    return { shown: g.slice(0, n), h, hs: [], grid: n }
  }
  if (!isSmall(vis[0])) return { shown: [vis[0]], h: visualH(vis[0], width), hs: [visualH(vis[0], width) - 12] }
  const full = Math.round(Math.min(CARD.visual, width * 0.58)), gap = 6
  const shown: PVisual[] = [], hs: number[] = []
  let h = 12
  for (const v of vis) {
    if (!isSmall(v)) continue
    const eh = visualH(v, width) - 12
    if (shown.length && h + gap + eh > full) break
    h += (shown.length ? gap : 0) + eh
    shown.push(v); hs.push(eh)
  }
  return { shown, h, hs }
}

/** The hover gallery's slides: a big visual each; small ones (equations, short code) packed in order,
 *  one under another, into slides at most `maxH` tall, each slide only as tall as what it holds. */
export function slidesOf(vis: PVisual[], width: number, maxH = 248): { items: PVisual[]; hs: number[]; h: number }[] {
  const out: { items: PVisual[]; hs: number[]; h: number }[] = []
  let cur: { items: PVisual[]; hs: number[]; h: number } | null = null
  for (const v of vis) {
    if (!isSmall(v)) { cur = null; out.push({ items: [v], hs: [maxH], h: maxH }); continue }
    const h = visualH(v, width) - 12
    if (!cur || cur.h + 6 + h > maxH) out.push(cur = { items: [], hs: [], h: -6 })
    cur.items.push(v); cur.hs.push(h); cur.h += 6 + h
  }
  return out
}

export interface Search { hits: Map<string, string> }    // turn id → snippet

/** A document page's previews from its layout: its figures, tables and equations (those the settings
 *  show); none (the card is its first line) when it has none; the page itself for a scan; a blank box
 *  of the usual size while it is not read yet. Undefined: not a page. */
function pagePreview(t: GraphTurn, s: Settings, lay: (path: string, page: number) => PageLayout | undefined): { vis: PVisual[]; title?: string } | undefined {
  const pv = t.visuals.find(v => v.k === 'page')
  if (!pv || pv.k !== 'page') return undefined
  if (!s.previews || !s.showPdfs) return { vis: [] }
  const L = lay(pv.path, pv.page)
  if (!L) return { vis: [{ k: 'crop', node: pv.node, path: pv.path, page: pv.page, region: 'wait', r: { k: 'figure', x: 0, y: 0, w: 1, h: 1 }, ar: 0.45, pw: 612 }] }
  const title = L.line ? `p. ${pv.page} · ${L.line}` : undefined
  if (L.scan) return { vis: [pv], title }
  const flag = { figure: 'showPdfs', table: 'showTables', eq: 'showEquations' } as const
  return {
    vis: L.regions.filter(r => s[flag[r.k]]).map(r => ({ k: 'crop', node: pv.node, path: pv.path, page: pv.page, region: r.k, r, ar: (r.h * L.ph) / (r.w * L.pw), pw: L.pw })),
    title,
  }
}

export function prepare(turns: GraphTurn[], trees: GraphTree[], s: Settings, expanded: Set<string>, search: Search | null,
  lay?: (path: string, page: number) => PageLayout | undefined): Item[] {
  const agent = new Set(trees.filter(t => t.agent && !t.check).map(t => t.id)), check = new Set(trees.filter(t => t.check).map(t => t.id))
  const archived = s.archived ? new Set<string>() : new Set(trees.filter(t => t.archived).map(t => t.id))
  let ts: GraphTurn[] = turns.filter(t => (s.subagents || !agent.has(t.group)) && (s.checks || !check.has(t.group)) && !archived.has(t.group))
    .map(t => (!s.guessedLinks && t.spawn === 'cli?' ? { ...t, parent: null, spawn: undefined } : t))
    // a chat started from a note, a document or another chat carries on its lane (it read all above): not a side branch
    .map(t => (t.spawn === 'seed' ? { ...t, spawn: undefined } : t))

  // the chat's main line, decided on all of it: what is hidden or folded below doesn't change it
  const main = mainLine(turns).main

  // ---- automated events (task notifications, slash commands): hidden, their children moved up to
  // the nearest shown turn; or (setting on) kept as thin lines
  // (an agent's own setup turn, Codex's instructions, always: it is not an event, nobody wrote it)
  const hidden = (t?: GraphTurn) => !!t?.auto && (!s.automated || t.role === 'system')
  if (ts.some(t => hidden(t))) {
    const byId = new Map(ts.map(t => [t.id, t]))
    const up = (id: string | null): string | null => { let p = id; while (p && hidden(byId.get(p))) p = byId.get(p)!.parent; return p }
    for (const t of ts) for (let p = t.parent ? byId.get(t.parent) : undefined; !hidden(t) && p && hidden(p); p = p.parent ? byId.get(p.parent) : undefined) if (!main.has(p.id)) main.delete(t.id)
    ts = ts.filter(t => !hidden(t)).map(t => (t.parent && hidden(byId.get(t.parent)) ? { ...t, parent: up(t.parent), spawn: t.spawn ?? (byId.get(t.parent)!.spawn === 'seed' ? undefined : byId.get(t.parent)!.spawn) } : t))
  }

  // ---- compaction: the turns above it on its own line fold away into it. On the main line it becomes
  // the root; on a fork it stays beside the turn the fork left (or the compaction that one folded into)
  const fold = new Map<string, Item['fold']>(), began = new Map<string, string>()
  if (!s.expandCompacted && !search) {
    const byId = new Map(ts.map(t => [t.id, t]))
    const anchor = new Map<string, string>()      // folded turn → the (shown) compaction it folds into
    const left = new Map<string, GraphTurn>()     // compaction → the first turn folded into it (it hangs where that one did)
    const compactions = ts.filter(t => t.kind === 'compact').sort((a, b) => (a.ts < b.ts ? 1 : -1))   // latest first
    for (const c of compactions) {
      if (anchor.has(c.id)) continue              // folded into a later compaction itself
      if (expanded.has(c.id)) { if (c.parent) fold.set(c.id, 'expanded'); continue }
      let x: GraphTurn = c
      for (let p; main.has(x.id) && (p = x.parent ? byId.get(x.parent) : undefined) && !anchor.has(p.id); x = p) anchor.set(p.id, c.id)
      if (x !== c) { fold.set(c.id, 'folded'); left.set(c.id, x); began.set(c.id, x.title) }
    }
    ts = ts.filter(t => !anchor.has(t.id)).map(t => {
      const top = left.get(t.id) ?? t, parent = top.parent && (anchor.get(top.parent) ?? top.parent)
      if (top !== t) { if (main.has(top.id)) main.add(t.id); else main.delete(t.id) }
      return parent === t.parent ? t : { ...t, parent, spawn: top.spawn }
    })
  }

  // ---- search: matches, the paths to them, dead branches; columns without a match drop out ------
  const state = new Map<string, State>()
  if (search) {
    const kids = new Map<string, GraphTurn[]>()
    const byId = new Map(ts.map(t => [t.id, t]))
    for (const t of ts) if (t.parent && byId.has(t.parent)) (kids.get(t.parent) ?? kids.set(t.parent, []).get(t.parent)!).push(t)
    const live = new Map<string, boolean>()
    const isLive = (root: GraphTurn) => {        // post-order without recursion (chains are long)
      const stack: [GraphTurn, boolean][] = [[root, false]]
      while (stack.length) {
        const [t, done] = stack.pop()!
        if (done) { live.set(t.id, search.hits.has(t.id) || (kids.get(t.id) ?? []).some(k => live.get(k.id))); continue }
        if (live.has(t.id)) continue
        live.set(t.id, false)
        stack.push([t, true])
        for (const k of kids.get(t.id) ?? []) stack.push([k, false])
      }
    }
    const roots = ts.filter(t => !t.parent || !byId.has(t.parent))
    roots.forEach(isLive)
    for (const t of ts) {
      const parentLive = !t.parent || !byId.has(t.parent) || live.get(t.parent)
      state.set(t.id, search.hits.has(t.id) ? 'hit' : live.get(t.id) ? 'path' : parentLive ? 'deadhead' : 'dead')
    }
    const keep = new Set<string>()
    for (const r of roots) if (live.get(r.id)) {
      for (const stack = [r]; stack.length; ) { const t = stack.pop()!; keep.add(t.id); stack.push(...(kids.get(t.id) ?? [])) }
    }
    ts = ts.filter(t => keep.has(t.id))
  }

  // search: everything that doesn't match is a thin grey line (hover still previews it), so the
  // matches get the room; rich previews only of the kinds chosen in the settings
  return ts.map(t => {
    const st = state.get(t.id) ?? (t.auto ? 'auto' : 'normal')
    const onMain = main.has(t.id) ? { main: true } : {}
    const pg = lay && pagePreview(t, s, lay)
    const vis: PVisual[] = pg ? pg.vis : s.previews ? t.visuals.filter(v => s[visualKind(v)]) : []
    const title = pg?.title ?? t.title
    if (st !== 'normal' && st !== 'hit') return { ...t, ...onMain, title, vis: [], h: CARD.thin, gap: CARD.thinGap, state: st }
    const h = CARD.line + (s.cardMeta ? CARD.meta : 0) + previewOf(vis).h
    return { ...t, ...onMain, title, vis, h, state: st, ...(fold.has(t.id) ? { fold: fold.get(t.id), began: began.get(t.id) } : {}) }
  })
}
