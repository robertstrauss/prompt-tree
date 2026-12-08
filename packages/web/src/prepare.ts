// What the canvas draws, from the graph and the view settings: agent sessions shown or not, turns
// before a context compaction folded away, search states, and each card's height. Pure.
import type { GraphTree, GraphTurn } from '../../core/src/forest.ts'
import { visualKind, type Settings } from './settings.ts'

export type State = 'normal' | 'hit' | 'path' | 'deadhead' | 'dead' | 'auto'

export interface Item extends GraphTurn {
  h: number
  gap?: number
  /** the visuals the card previews (kinds chosen in the settings; `visuals` keeps all, for the hover gallery) */
  vis: GraphTurn['visuals']
  state: State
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
export function visualH(v: GraphTurn['visuals'][number], width: number = CARD.w): number {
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
    default: return full
  }
}

/** What a preview box `width` wide shows, and its height (with margins): its first visual, or, when
 *  that is an equation, as many of the turn's equations as fit the usual visual height, one under
 *  another (each is short, so several fit where one image would go). */
export function previewOf(vis: GraphTurn['visuals'], width: number = CARD.w): { shown: GraphTurn['visuals']; h: number; hs: number[]; grid?: number } {
  if (!vis.length) return { shown: [], h: 0, hs: [] }
  // several graphics: tiled, cropped to fill their cells, in up to a square of the box's width (two
  // side by side; three as one tall and two stacked; four in a 2×2); more than four would make each small
  const g = vis.filter(v => GRAPHIC.has(v.k))
  if (g.length >= 2) {
    const n = Math.min(4, g.length), w = width - 2
    const h = 12 + Math.round(n === 2 ? w / 2 : n === 3 ? w * 2 / 3 : w)
    return { shown: g.slice(0, n), h, hs: [], grid: n }
  }
  if (vis[0].k !== 'eq') return { shown: [vis[0]], h: visualH(vis[0], width), hs: [visualH(vis[0], width) - 12] }
  const full = Math.round(Math.min(CARD.visual, width * 0.58)), gap = 6
  const shown: GraphTurn['visuals'] = [], hs: number[] = []
  let h = 12
  for (const v of vis) {
    if (v.k !== 'eq') continue
    const eh = visualH(v, width) - 12
    if (shown.length && h + gap + eh > full) break
    h += (shown.length ? gap : 0) + eh
    shown.push(v); hs.push(eh)
  }
  return { shown, h, hs }
}

export interface Search { hits: Map<string, string> }    // turn id → snippet

export function prepare(turns: GraphTurn[], trees: GraphTree[], s: Settings, expanded: Set<string>, search: Search | null): Item[] {
  const agent = new Set(trees.filter(t => t.agent).map(t => t.id))
  let ts: GraphTurn[] = turns.filter(t => s.subagents || !agent.has(t.group))
    .map(t => (!s.guessedLinks && t.spawn === 'cli?' ? { ...t, parent: null, spawn: undefined } : t))

  // ---- automated events (task notifications, slash commands): hidden, their children moved up to
  // the nearest shown turn; or (setting on) kept as thin lines
  if (!s.automated && ts.some(t => t.auto)) {
    const byId = new Map(ts.map(t => [t.id, t]))
    const up = (id: string | null): string | null => { let p = id; while (p && byId.get(p)?.auto) p = byId.get(p)!.parent; return p }
    ts = ts.filter(t => !t.auto).map(t => (t.parent && byId.get(t.parent)?.auto ? { ...t, parent: up(t.parent) } : t))
  }

  // ---- compaction: a compaction's ancestors fold away and it becomes the root -------------------
  const fold = new Map<string, Item['fold']>()
  if (!s.expandCompacted && !search) {
    const byId = new Map(ts.map(t => [t.id, t]))
    const anchor = new Map<string, string>()      // folded turn → the (shown) compaction it folds into
    const compactions = ts.filter(t => t.kind === 'compact').sort((a, b) => (a.ts < b.ts ? 1 : -1))   // latest first
    for (const c of compactions) {
      if (anchor.has(c.id)) continue              // folded into a later compaction itself
      if (expanded.has(c.id)) { if (c.parent) fold.set(c.id, 'expanded'); continue }
      let folded = 0
      for (let p = c.parent ? byId.get(c.parent) : undefined; p && !anchor.has(p.id); p = p.parent ? byId.get(p.parent) : undefined) {
        anchor.set(p.id, c.id); folded++
      }
      if (folded || (c.parent && anchor.has(c.parent))) fold.set(c.id, 'folded')
    }
    ts = ts.filter(t => !anchor.has(t.id))
      .map(t => (t.parent && anchor.has(t.parent) ? { ...t, parent: fold.has(t.id) ? null : anchor.get(t.parent)! } : t))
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
    const vis = s.previews ? t.visuals.filter(v => s[visualKind(v)]) : []
    if (st !== 'normal' && st !== 'hit') return { ...t, vis: [], h: CARD.thin, gap: CARD.thinGap, state: st }
    const h = CARD.line + (s.cardMeta ? CARD.meta : 0) + previewOf(vis).h
    return { ...t, vis, h, state: st, ...(fold.has(t.id) ? { fold: fold.get(t.id) } : {}) }
  })
}
