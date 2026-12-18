// The tree canvas (SPEC §4): git-graph columns on a zoomable plane.
// One CSS-transformed layer holds DOM cards (only those in view) and one SVG of wires. The view
// transform is written straight to the DOM on every input event; React re-renders only when the set
// of visible cards or the zoom band changes. Zooming in past the closest zoom on a card enters it (§5).
import { CardCopy, pageMarkdown } from './CardCopy.tsx'
import { PageDoc, pageUrl } from './PageFrame.tsx'
import { Highlighted } from './codelang.tsx'
import { eqChunks, eqRelPieces } from './eqbreak.ts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { layout, type Layout, type Placed } from '../../core/src/layout.ts'
import { blobUrl, getPath, getTurn, modelBadge, prefetchPath, when, type PathNode, type TreeMeta, type Turn, reveal } from './api.ts'
import { Fence } from './Fence.tsx'
import { ItemTitle } from './ItemMenu.tsx'
import { CARD, eqCropW, isSmall, previewOf, slidesOf, type Crop, type Item, type PVisual } from './prepare.ts'
import type { Settings } from './settings.ts'
import { Md } from './md.tsx'
import katex from 'katex'
import { PdfThumb, ThumbW, markMoving } from './pdf.tsx'
import * as keys from './keys.ts'
import { useCrop } from './pagework.ts'
import { splitSeed, stickyQuestion } from '../../core/src/turns.ts'
import type { DirNode } from './dirtree.ts'

export const LANE_W = 560, CARD_W = CARD.w, DOT_X = 12, CARD_X = 28, GAP = 14, INDENT = 34
const Z_MIN = 0.04, Z_MAX = 2.2, TOP = -110   // TOP: world y above the column headers       // past Z_MAX, zooming in on a card enters it
const SPAWN_LABEL = { agent: '↳ subagent', cli: '↳ claude -p', 'cli?': '↳ claude -p?', seed: '↳ started here' } as const
export const SPAWN_TITLE = {
  agent: 'a subagent started by the Agent tool call in the turn above',
  cli: 'a headless run started by a shell command (containing its prompt) in the turn above',
  'cli?': 'a headless run, linked by time: started while a shell command in the turn above was running',
  seed: 'An agent started from the turn above: its session began with everything above as its context',
} as const
const FAR = 0.075                     // below this zoom, cards drop their text and previews
const LOW = 0.3                       // below this one, small thumbnails, and no buttons too small to use

interface View { x: number; y: number; z: number }     // screen = (world - (x, y)) * z
type Band = 'far' | 'low' | 'mid' | 'near'
const bandOf = (z: number): Band => (z < FAR ? 'far' : z < LOW ? 'low' : z < 1.4 ? 'mid' : 'near')

export interface OpenOpts { mode: 'full' | 'half'; focus?: string; from?: DOMRect; /** focus the prompt at the chat's end */ compose?: boolean; /** and send from it as a new branch (a fork) */ fork?: boolean }
export interface CanvasApi {
  /** Center a card at zoom z (default: keep zoom); returns its screen rect. */
  focus: (id: string, z?: number) => DOMRect | null
  rectOf: (id: string) => DOMRect | null
  /** Timeline: the row of a time, and that row's top (world y), shared with aligned sidebars. */
  timeRank: (ts: string) => number | undefined
  timeY: (ts: string) => number | undefined
  /** The view (screen = (world − (x, y)) · z, from the canvas's top left) and the layout's version. */
  view: () => View & { top: number; version: number }
  listen: (f: () => void) => () => void
  panBy: (dx: number, dy: number) => void
  /** The card nearest the middle of the screen. */
  middle: () => string | undefined
  /** Glide the view to center a card at zoom z, calling `frame` with its screen rect as it goes. */
  /** Move to a card (or to `at`, a view's centre) at zoom z, calling frame with the card's screen rect. */
  animate: (id: string, z: number, ms: number, frame?: (r: DOMRect, e: number) => void, at?: { cx: number; cy: number }) => Promise<void>
  /** The view now: zoom and the world point at the screen's centre. */
  centre: () => { z: number; cx: number; cy: number }
}
export const GIT_ROW = 22

export interface CanvasProps {
  items: Item[]
  /** Timeline: more times to give rows to (commits of the git sidebar). */
  extraStamps?: string[]
  commitsByTurn?: Map<string, string[]>
  onCommit?: (sha: string) => void
  trees: TreeMeta[]
  settings: Settings
  selected?: string | null
  /** The card whose row is hovered in the list: drawn on a light patch */
  lit?: string | null
  entered: boolean
  api: RefObject<CanvasApi | null>
  onOpen: (t: Turn, o: OpenOpts) => void
  onFold: (id: string, expand: boolean) => void
  /** The folders the chats worked in, drawn above their headers; `rank` orders the columns by folder. */
  dirs?: { tree: DirNode; rank: Map<string, number>; height: number }
  onDir?: (path: string) => void
  /** The workspace: when it changes, the view goes to its chats (top left) instead of tweening. */
  scope?: string
  /** Citations (documents): a wire from the citing page to the cited document's first page. */
  cites?: { from: string; to?: string; title: string }[]
  /** Work: a column's title closes it (×, on hover) and drags it left or right among the others */
  onCloseGroup?: (group: string) => void
  onMoveGroup?: (group: string, target: string, after: boolean) => void
  /** A click on a title that can't be dragged: open the chat at its newest turn (a document at its start). */
  onOpenGroup?: (group: string) => void
  /** a chat's forks, counted (its title's menu deletes them with it) */
  forksOf?: (group: string) => number
  /** Graph: a card was dragged by its title, by (dx, dy) in the world. */
  onPlace?: (id: string, dx: number, dy: number) => void
  /** how far below the screen's top the stuck folder tree and titles sit (under a floating top bar, or not) */
  topPad?: number
  /** The cards on screen and within half a screen around it, nearest first (on screen before the rest). */
  onNear?: (ids: string[]) => void
  /** Graph mode: each item (one card per chat or document) where it is, and the wires between them
   *  (a branch or subagent, a side question, a citation, a file a chat read or wrote) */
  graph?: { pos: Map<string, { x: number; y: number }>; links: GraphLink[]; /** the world's top left (else the cards' own) */ origin?: { x: number; y: number }; /** moving on its own (physics): no tweens */ live?: boolean }
  /** Graph physics: a card held by its title (dx, dy: how far from where it was picked up), and let go of */
  onDragNode?: (id: string, phase: 'start' | 'move' | 'end', dx: number, dy: number) => void
  onUnpin?: (id: string) => void
}
export interface GraphLink { from: string; to: string; kind: 'branch' | 'spawn' | 'note' | 'cites' | 'read' | 'wrote' }

// folder tree above the headers, in header units (scaled by --hs with them, from the headers' bottom)
/** An external-link mark (a box, an arrow out of its corner): show the file in the system's file manager. */
export const REVEAL = <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" /></svg>
const GLABEL: Record<GraphLink['kind'], string> = { branch: 'a branch', spawn: 'started by the other (a subagent, a headless run)', note: 'a side question or note',
  cites: 'cites', read: 'the chat read this file', wrote: 'the chat wrote this file' }
/** Graph mode: each item where it was placed, one card, no columns' rows. */
function placedLayout(items: Item[], pos: Map<string, { x: number; y: number }>, moving?: { id: string; dx: number; dy: number } | null, origin?: { x: number; y: number }): Layout {
  const placed = new Map<string, Placed>(), columns: Layout['columns'] = []
  let minX = Infinity, minY = Infinity
  for (const t of items) { const p = pos.get(t.id); if (p) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y) } }
  if (origin) { minX = origin.x; minY = origin.y }
  // (one being dragged moves alone: the others keep their places, the origin with them)
  if (moving) { const p = pos.get(moving.id); if (p) pos = new Map(pos).set(moving.id, { x: p.x + moving.dx, y: p.y + moving.dy }) }
  let width = 0, height = 0
  items.forEach((t, i) => {
    const p = pos.get(t.id)
    if (!p) return
    const x = p.x - minX, y = p.y - minY + 40
    placed.set(t.id, { id: t.id, col: i, lane: 0, row: 0, x, y, h: t.h, twig: false })
    columns.push({ root: t.id, x, lanes: 1, rows: 1, last_ts: t.last_ts, y1: y + t.h })
    width = Math.max(width, x + LANE_W); height = Math.max(height, y + t.h)
  })
  return { placed, wires: [], columns, width, height }
}
const PIN_KEY = 'pt.pinned'
/** Six dots, three across and two down: a drag handle. */
const GRIP = <svg viewBox="0 0 16 8" width="16" height="8" fill="currentColor"><circle cx="3" cy="2" r="1.2" /><circle cx="8" cy="2" r="1.2" /><circle cx="13" cy="2" r="1.2" /><circle cx="3" cy="6.5" r="1.2" /><circle cx="8" cy="6.5" r="1.2" /><circle cx="13" cy="6.5" r="1.2" /></svg>
const PIN = <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M6 2h4l-.6 4 2.6 2.4H4L6.6 6zM8 8.4V14" /></svg>
const HEAD_H = 34, DIR_ROW = 32, DIR_LABEL = 18
const dirTop = (height: number) => HEAD_H + 22 + height * DIR_ROW + DIR_LABEL     // above the headers' bottom
/** The root's parent folder (drawn above the root, to go up), if it has one. */
/** Rows the folder tree takes: its own, and one for the root's parent. */
// the root itself is not drawn (the workspace name at the top says it), nor its parent: rows from depth 1
const dirRows = (D: { tree: DirNode; height: number }) => D.height - 1
const hsOf = (z: number) => Math.min(5, Math.max(1, 0.85 / z))

export function Canvas({ items, extraStamps, commitsByTurn, onCommit, trees, settings, selected, lit, entered, api, onOpen, onFold, dirs, onDir, scope, cites, onNear, topPad = 58, onCloseGroup, onMoveGroup, onOpenGroup, forksOf, onPlace, graph, onDragNode, onUnpin }: CanvasProps) {
  const nearCb = useRef(onNear)
  nearCb.current = onNear
  const nearT = useRef(0)
  const byId = useMemo(() => new Map(items.map(t => [t.id, t])), [items])
  const treeTitle = useMemo(() => new Map(trees.map(t => [t.id, t.title])), [trees])
  const colRank = dirs ? (root: string) => dirs.rank.get(byId.get(root)?.group ?? '') ?? 1e9 : undefined
  // pinned columns stay leftmost (SPEC §4.1); kept per browser, by their first turn
  const [pinned, setPinned] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(PIN_KEY) ?? '[]') } catch { return [] } })
  const togglePin = (id: string) => setPinned(p => {
    const next = p.includes(id) ? p.filter(x => x !== id) : [...p, id]
    localStorage.setItem(PIN_KEY, JSON.stringify(next))
    return next
  })
  const opts = { laneW: LANE_W, rowH: CARD.line + GAP, gap: GAP, twigs: true, indent: INDENT, colRank, pinned }
  // graph: a card dragged by its title (over the places it had when picked up: once its drop is saved
  // and the places come back, it is where they say)
  const [moving, setMoving] = useState<{ id: string; dx: number; dy: number; base: unknown } | null>(null)
  const movingRef = useRef(false)          // while dragged and as it lands: no easing, no view-follow
  const L0: Layout = useMemo(() => graph ? placedLayout(items, graph.pos, moving?.base === graph ? moving : null, graph.origin) : layout(items, opts), [items, dirs, pinned, graph, moving])
  useEffect(() => { if (moving && moving.base !== graph) { setMoving(null); requestAnimationFrame(() => { movingRef.current = false }) } }, [graph, moving])   // eslint-disable-line react-hooks/exhaustive-deps
  const graphRef = useRef(graph); graphRef.current = graph

  // timeline: rows are the distinct timestamps of the cards near the screen horizontally (so gaps
  // don't scale with time, and only what is on screen or about to be makes room)
  const [inView, setInView] = useState('')        // ids of cards near the screen, for the timeline
  const tl = useRef<{ rank: (ts: string) => number; extra: Set<string>; has: Set<string>; stamps: string[] } | null>(null)
  const L: Layout = useMemo(() => {
    if (!settings.timeline || graph) { tl.current = null; return L0 }
    const near = new Set(inView.split(',').filter(Boolean))
    const own = [...new Set(items.filter(t => near.size === 0 || near.has(t.id)).map(t => t.ts))].sort()
    // aligned times (commits) within the span of the chats in view, plus a margin
    const lo = own.length ? new Date(Date.parse(own[0]) - 2 * 3600_000).toISOString() : ''
    const hi = own.length ? new Date(Date.parse(own.at(-1)!) + 2 * 3600_000).toISOString() : ''
    const extra = new Set((extraStamps ?? []).filter(ts => ts >= lo && ts <= hi))
    const stamps = [...new Set([...own, ...extra])].sort()
    const rank = (ts: string) => {                // lower bound: columns out of view squeeze in between
      let lo = 0, hi = stamps.length
      while (lo < hi) { const m = (lo + hi) >> 1; if (stamps[m] < ts) lo = m + 1; else hi = m }
      return lo
    }
    tl.current = { rank, extra, has: new Set(stamps), stamps }
    const minRows = new Map([...extra].map(ts => [rank(ts), GIT_ROW]))
    return layout(items, { ...opts, rowOf: id => rank(byId.get(id)!.ts), minRows, ...(near.size ? { sizes: (id: string) => near.has(id) } : {}) })
  }, [L0, settings.timeline, inView, extraStamps])  // eslint-disable-line react-hooks/exhaustive-deps
  const version = useMemo(() => ({ n: 0 }), [])
  useMemo(() => { version.n++ }, [L])              // eslint-disable-line react-hooks/exhaustive-deps

  const host = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const stick = useRef<HTMLDivElement>(null)       // the folder tree and column titles, kept at the top
  const fade = useRef<HTMLDivElement>(null)
  const view = useRef<View>({ x: -40, y: -110, z: 0.7 })
  const [visible, setVisible] = useState<string[]>([])
  const [xRange, setXRange] = useState('')            // headers are drawn only near the screen ("lo:hi" in 4-lane steps)
  const [band, setBand] = useState<Band>('mid')
  const [hover, setHover] = useState<{ id: string; rect: DOMRect } | null>(null)
  useEffect(() => {                                  // hovering a card starts loading its chat
    const t = hover && byId.get(hover.id)
    if (!t) return
    const k = setTimeout(() => prefetchPath(t), 90)
    return () => clearTimeout(k)
  }, [hover, byId])
  const S = useRef(settings); S.current = settings
  // while the canvas moves (a pan, its momentum after the fingers lift) cards sliding under a still
  // pointer don't open previews; one opens on the next real pointer move once it has settled
  const lastPan = useRef(0)
  const hoverCard = (id: string, rect: DOMRect | null) => {
    if (rect && (performance.now() - lastPan.current < 250 || id.startsWith('draft:'))) return
    // zoomed in so far that the card is half the preview's size (or more), it shows enough itself
    if (rect) {
      const sc = Math.max(1, view.current.z), t = byId.get(id)
      const pw = (Math.max(rect.width / sc, 460) + 16) * sc, ph = t?.visuals?.length ? innerHeight * 0.7 : 260 * sc
      if (Math.max(rect.width, rect.height) >= 0.5 * Math.max(pw, ph)) { setHover(null); return }
    }
    setHover(rect ? { id, rect } : null)
  }
  const LR = useRef(L); LR.current = L
  const dirsRef = useRef(dirs); dirsRef.current = dirs

  // ---- view ------------------------------------------------------------------------------
  const frame = useRef(0)
  const lastKey = useRef('')
  const anchor = useRef<{ id: string; sx: number; sy: number } | null>(null)   // kept still across relayouts
  const nearMid = useRef<{ id: string; sx: number; sy: number }[]>([])           // fallbacks, if the anchor goes
  const applied = useRef<View | null>(null)
  const settle = useRef(0)
  const boundsOf = (v: View) => {
    const h = host.current!, L = LR.current
    const W = h.clientWidth / v.z, H = h.clientHeight / v.z, m = 80 / v.z
    const mid = CARD_X + CARD_W / 2
    const xlo = Math.min(-m - 84, mid - W / 2), xhi = Math.max(L.width + m - W, L.width - LANE_W + mid - W / 2)
    const D = dirsRef.current
    const ylo = (D && D.height ? Math.min(TOP, -HEAD_H - hsOf(v.z) * (dirTop(dirRows(D)) + 14)) : TOP) - 70 / v.z
    let bottom = -Infinity
    for (const c of L.columns) if (c.x < v.x + W && c.x + c.lanes * LANE_W > v.x) bottom = Math.max(bottom, c.y1)
    if (bottom === -Infinity) bottom = L.height
    return { xlo: Math.min(xlo, xhi), xhi: Math.max(xlo, xhi), ylo, yhi: Math.max(ylo, bottom - H / 2) }
  }
  // the view, kept per workspace and mode, so a reload comes back to it
  const saveT = useRef(0)
  const scopeRef = useRef(scope); scopeRef.current = scope
  const saveView = () => {
    clearTimeout(saveT.current)
    saveT.current = window.setTimeout(() => { if (scopeRef.current) localStorage.setItem(`pt.view:${scopeRef.current}`, JSON.stringify(view.current)) }, 400)
  }
  const apply = () => {
    const el = layer.current, h = host.current
    if (!el || !h) return
    saveView()
    // bounds: not above the roots' headers, not past either end of the row of trees, not below the
    // bottom of the trees on screen (any card can still be centered). A move that leaves them is
    // stopped there; when the bounds themselves move (a horizontal pan past a long tree's end, a
    // search, a setting) the view eases back in instead of jumping.
    const b = boundsOf(view.current)
    const prev = applied.current
    let out = false
    const fit = (val: number, lo: number, hi: number, was: number | undefined) => {
      if (val >= lo && val <= hi) return val
      const to = val < lo ? lo : hi
      if (was === undefined || (was >= lo - 0.5 && was <= hi + 0.5) || tweening.current) return to
      out = true
      const eased = val + (to - val) * 0.2
      return val < lo ? Math.max(eased, was) : Math.min(eased, was)     // never further out than it was
    }
    const nx = fit(view.current.x, b.xlo, b.xhi, prev?.z === view.current.z ? prev.x : undefined)
    const ny = fit(view.current.y, b.ylo, b.yhi, prev?.z === view.current.z ? prev.y : undefined)
    if (nx !== view.current.x || ny !== view.current.y) view.current = { ...view.current, x: nx, y: ny }
    applied.current = { ...view.current }
    if (out && !settle.current) settle.current = requestAnimationFrame(() => { settle.current = 0; apply() })
    const v = view.current
    markMoving()                                     // pages' thumbnails wait to be drawn until it stops
    el.style.transform = `translate(${-v.x * v.z}px, ${-v.y * v.z}px) scale(${v.z})`
    // headers stay legible. Set where they are only: on the whole layer it restyled every card each frame
    const sk = stick.current
    // (graph mode: the titles, legible when zoomed out, grow upward from their card's top)
    const hsHost = graphRef.current ? sk?.parentElement : sk
    if (hsHost) { hsHost.style.setProperty('--hs', String(hsOf(v.z))); hsHost.style.setProperty('--z', String(v.z)) }
    if (S.current.dotGrid) {
      let g = 24
      while (g * v.z < 14) g *= 4
      const sz = g * v.z
      h.style.backgroundSize = `${sz}px ${sz}px`
      h.style.backgroundPosition = `${-((v.x * v.z) % sz) - sz / 2}px ${-((v.y * v.z) % sz) - sz / 2}px`
    }
    if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; cull() })
    stickTop()
    placeDirs()
    for (const f of listeners) f()
  }
  const listeners = useMemo(() => new Set<() => void>(), [])
  const topPadRef = useRef(topPad); topPadRef.current = topPad
  // the folder tree and the titles stay at the top of the screen (below the search bar) once the
  // canvas is panned down past them, tighter (no dates), the trees fading out beneath them
  const stickTop = () => {
    const st = stick.current, fd = fade.current
    if (!st || !fd || graphRef.current) return
    const v = view.current, hs = hsOf(v.z), D = dirsRef.current
    const top = -HEAD_H - hs * (D && D.height ? dirTop(dirRows(D)) : HEAD_H + 16)     // world y of the block's top
    const pad = topPadRef.current / v.z
    const shift = Math.max(0, v.y + pad - top)
    st.style.transform = shift ? `translateY(${shift}px)` : ''
    st.classList.toggle('stuck', shift > 0)
    const W = (host.current?.clientWidth ?? 2000) / v.z                // only as wide as the screen (a world-wide layer is costly)
    fd.style.left = `${v.x - W * 0.25}px`; fd.style.width = `${W * 1.5}px`
    fd.style.top = `${top - pad}px`
    fd.style.height = `${-HEAD_H - (top - pad) + 46 / v.z}px`
  }
  useEffect(() => { stickTop() }, [topPad])          // eslint-disable-line react-hooks/exhaustive-deps
  // folder labels: over the middle of what they hold, or if that is off screen, as near it as the
  // screen allows without leaving their span
  const placeDirs = () => {
    const el = layer.current, h = host.current
    if (!el || !h || !dirsRef.current) return
    const v = view.current, m = 90 / v.z, lo = v.x + m, hi = v.x + h.clientWidth / v.z - m
    for (const d of el.querySelectorAll<HTMLElement | SVGPathElement>('[data-x0]')) {
      const x0 = +d.dataset.x0!, x1 = +d.dataset.x1!
      const x = Math.min(x1, Math.max(x0, Math.min(hi, Math.max(lo, (x0 + x1) / 2))))
      if (d instanceof SVGPathElement) d.setAttribute('d', `M${x},${d.dataset.y}V${d.dataset.yb}`)
      else d.style.left = `${x}px`
    }
  }
  useLayoutEffect(() => { stickTop(); placeDirs() })
  useLayoutEffect(() => { apply() }, [!!graph])      // eslint-disable-line react-hooks/exhaustive-deps  (the new element's title size)
  const tlTimer = useRef(0)
  const cull = () => {
    const v = view.current, h = host.current, L = LR.current
    if (!h) return
    const W = h.clientWidth / v.z, H = h.clientHeight / v.z
    const x0 = v.x - W * 0.5, x1 = v.x + W * 1.5, y0 = v.y - H * 0.5, y1 = v.y + H * 1.5
    const ids: string[] = []
    let best = Infinity
    if (!tweening.current) anchor.current = null    // (a stale one would pull the view back after a jump)
    const mids: { id: string; sx: number; sy: number; d: number }[] = []
    const cx = v.x + W / 2, cy = v.y + H / 2
    for (const p of L.placed.values()) {
      if (p.x + LANE_W > x0 && p.x < x1 && p.y + p.h > y0 && p.y < y1) {
        ids.push(p.id)
        const d = Math.hypot(p.x + CARD_X + CARD_W / 2 - cx, p.y + p.h / 2 - cy)
        if (!tweening.current) mids.push({ id: p.id, sx: (p.x - v.x) * v.z, sy: (p.y - v.y) * v.z, d })
        if (d < best && !tweening.current) { best = d; anchor.current = { id: p.id, sx: (p.x - v.x) * v.z, sy: (p.y - v.y) * v.z } }
      }
    }
    if (!tweening.current) nearMid.current = mids.sort((a, b) => a.d - b.d).slice(0, 60)
    // what to read first (documents' pages): on screen, nearest the middle first; then the half screen around
    if (nearCb.current) {
      clearTimeout(nearT.current)
      nearT.current = window.setTimeout(() => {
        const sx0 = v.x, sx1 = v.x + W, sy0 = v.y, sy1 = v.y + H
        const r = ids.map(id => {
          const p = L.placed.get(id)!
          const on = p.x + CARD_X + CARD_W > sx0 && p.x + CARD_X < sx1 && p.y + p.h > sy0 && p.y < sy1
          return { id, d: (on ? 0 : 1e9) + Math.hypot(p.x + CARD_X + CARD_W / 2 - cx, p.y + p.h / 2 - cy) }
        }).sort((a, b) => a.d - b.d)
        nearCb.current?.(r.map(x => x.id))
      }, 80)
    }
    const key = ids.join(',')
    if (key !== lastKey.current) { lastKey.current = key; setVisible(ids) }
    const q = LANE_W * 4, xr = `${Math.floor(x0 / q)}:${Math.ceil(x1 / q)}`     // the columns' headers near the screen
    setXRange(prev => (prev === xr ? prev : xr))
    const b = bandOf(v.z)
    setBand(prev => (prev === b ? prev : b))
    if (S.current.timeline) {
      clearTimeout(tlTimer.current)
      tlTimer.current = window.setTimeout(() => {
        const near: string[] = []
        // cards on screen or just past its edges (a thin strip, so rows open as they scroll in, not before)
        const m = Math.max(80 / v.z, W * 0.06)
        for (const p of L.placed.values()) if (p.x + CARD_X + CARD_W > v.x - m && p.x < v.x + W + m) near.push(p.id)
        const key = near.sort().join(',')
        setInView(prev => (prev === key ? prev : key))
      }, 220)
    }
  }
  // a relayout (timeline rows, folding, search) moves cards smoothly to their new places, keeping the
  // card at the middle of the screen still
  const [tween, setTween] = useState<{ from: Frozen; t: number } | null>(null)
  const tweenRef = useRef<{ from: Frozen; to: Layout; t: number } | null>(null)
  const tweening = useRef(false)
  const prevL = useRef<Layout | null>(null)
  const prevScope = useRef(scope)
  useLayoutEffect(() => {
    const prev = prevL.current
    prevL.current = L
    lastKey.current = ''
    const moved = prevScope.current !== scope
    prevScope.current = scope
    // start (or, in another workspace, start again) with the folders and the first chats in view
    if (!prev || moved) {
      let kept: View | null = null
      try { const v = JSON.parse(localStorage.getItem(`pt.view:${scope}`) ?? 'null'); if (v && [v.x, v.y, v.z].every(Number.isFinite)) kept = v } catch { /* none */ }
      if (kept) view.current = kept
      else { view.current = { ...view.current, x: -40 }; view.current = { ...view.current, y: boundsOf(view.current).ylo + 40 / view.current.z } }
    }
    if (!prev || prev === L || moved || movingRef.current || graphRef.current?.live){ tweenRef.current = null; setTween(null); apply(); return }
    const cur = tweenRef.current
    const from: Frozen = cur ? freeze(cur.from, cur.to, cur.t) : freeze(prev, prev, 1)
    // keep the card at the middle still, or (if it went: a search, a setting) the nearest one that stayed
    // (not while a column is dragged: the others slide under a still view)
    const a = colDrag.current ? null : anchor.current && L.placed.has(anchor.current.id) ? anchor.current : nearMid.current.find(m => L.placed.has(m.id)) ?? null
    const t0 = performance.now()
    let raf = 0, was = a ? at(from, L, a.id, 0) : null
    tweening.current = true
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / TWEEN_MS)
      tweenRef.current = { from, to: L, t }
      setTween({ from, t })
      // follow the card's movement (not its old screen spot), so a pan made meanwhile is kept
      const p = a && at(from, L, a.id, t)
      if (p && was) view.current = { ...view.current, x: view.current.x + p.x - was.x, y: view.current.y + p.y - was.y }
      if (p) was = p
      apply()
      if (t < 1) raf = requestAnimationFrame(step)
      else { tweening.current = false; tweenRef.current = null; setTween(null) }
    }
    step()
    return () => { cancelAnimationFrame(raf); tweening.current = false }
  }, [L, scope])                                            // eslint-disable-line react-hooks/exhaustive-deps
  const P = (id: string) => (tween ? at(tween.from, L, id, tween.t) : L.placed.get(id))
  const colX = (c: Layout['columns'][number]) => {
    const f = tween?.from.cols.get(c.root)
    return f === undefined ? c.x : f + (c.x - f) * ease(tween!.t)
  }
  useEffect(() => {
    const h = host.current!
    if (!settings.dotGrid) { h.style.backgroundSize = ''; h.style.backgroundPosition = '' }
    apply()
  }, [settings.dotGrid])                            // eslint-disable-line react-hooks/exhaustive-deps

  const rectOf = (id: string) => {
    const p = LR.current.placed.get(id), h = host.current
    if (!p || !h) return null
    const v = view.current, r = h.getBoundingClientRect()
    return new DOMRect(r.left + (p.x + CARD_X - v.x) * v.z, r.top + (p.y - v.y) * v.z, CARD_W * v.z, p.h * v.z)
  }
  api.current = {
    rectOf,
    timeRank: ts => tl.current?.rank(ts),
    timeY: ts => {
      const t = tl.current
      if (!t || !t.has.has(ts)) return undefined     // (a time outside the rows in view has none of its own)
      const r = t.rank(ts)
      return LR.current.rowY?.get(r)
    },
    view: () => ({ ...view.current, top: host.current?.getBoundingClientRect().top ?? 0, version: version.n }),
    listen: f => { listeners.add(f); return () => { listeners.delete(f) } },
    panBy: (dx, dy) => { const v = view.current; view.current = { ...v, x: v.x + dx / v.z, y: v.y + dy / v.z }; setHover(null); apply() },
    middle: () => anchor.current?.id,
    centre: () => { const v = view.current, h = host.current; return { z: v.z, cx: v.x + (h?.clientWidth ?? 0) / 2 / v.z, cy: v.y + (h?.clientHeight ?? 0) / 2 / v.z } },
    animate: (id, z1, ms, frame, at) => new Promise<void>(done => {
      const p = LR.current.placed.get(id), h = host.current
      if (!p || !h) return done()
      const v0 = { ...view.current }, W = h.clientWidth, H = h.clientHeight
      const c0 = { x: v0.x + W / 2 / v0.z, y: v0.y + H / 2 / v0.z }
      const c1 = at ? { x: at.cx, y: at.cy } : { x: p.x + CARD_X + CARD_W / 2, y: p.y + p.h / 2 }
      const t0 = performance.now()
      setHover(null)
      const step = () => {
        const t = Math.min(1, (performance.now() - t0) / ms), e = ease(t)
        const z = Math.exp(Math.log(v0.z) + (Math.log(z1) - Math.log(v0.z)) * e)
        const cx = c0.x + (c1.x - c0.x) * e, cy = c0.y + (c1.y - c0.y) * e
        view.current = { z, x: cx - W / 2 / z, y: cy - H / 2 / z }
        apply()
        const r = rectOf(id)
        if (r) frame?.(r, e)
        if (t < 1) requestAnimationFrame(step); else done()
      }
      step()
    }),
    focus: (id, z) => {
      const p = LR.current.placed.get(id), h = host.current
      if (!p || !h) return null
      const zz = z ?? view.current.z
      view.current = { z: zz, x: p.x + CARD_X + CARD_W / 2 - h.clientWidth / 2 / zz, y: p.y + p.h / 2 - h.clientHeight / 2 / zz }
      apply()
      return rectOf(id)
    },
  }

  // zoom around a point; pushing on past Z_MAX enters the card under it
  const push = useRef({ amount: 0, t: 0 })
  const zoomAt = (sx: number, sy: number, f: number) => {
    const v = view.current
    const now = performance.now()
    if (now - push.current.t > 400 || f < 1) push.current.amount = 0
    push.current.t = now
    if (f > 1 && v.z >= Z_MAX * 0.999) {
      push.current.amount += Math.log(f)
      if (push.current.amount > 0.3) { push.current.amount = 0; enterAt(sx, sy); return }
    }
    const z = Math.min(Z_MAX, Math.max(Z_MIN, v.z * f))
    const wx = v.x + sx / v.z, wy = v.y + sy / v.z        // world point under the cursor stays put
    view.current = { x: wx - sx / z, y: wy - sy / z, z }
    setHover(null)
    apply()
  }
  const enterAt = (sx: number, sy: number) => {
    const v = view.current, wx = v.x + sx / v.z, wy = v.y + sy / v.z
    let best: string | null = null, d0 = Infinity
    for (const id of lastKey.current.split(',')) {
      const p = LR.current.placed.get(id)
      if (!p) continue
      const dx = Math.max(p.x + CARD_X - wx, 0, wx - (p.x + CARD_X + CARD_W)), dy = Math.max(p.y - wy, 0, wy - (p.y + p.h))
      const d = Math.hypot(dx, dy)
      if (d < d0) { d0 = d; best = id }
    }
    const t = best && byId.get(best)
    if (t) onOpen(t, { mode: 'full', from: rectOf(t.id) ?? undefined })
  }

  // wheel: pinch (ctrl) zooms; two-finger scroll pans, snapping to an axis when close to one
  const gesture = useRef({ dx: 0, dy: 0, t: 0, axis: null as 'x' | 'y' | null })
  useEffect(() => {
    const h = host.current!
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = h.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) return zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0105)))
      const k = e.deltaMode ? 16 : 1
      let dx = e.deltaX * k, dy = e.deltaY * k
      if (e.shiftKey && !dx) { dx = dy; dy = 0 }
      const g = gesture.current, now = performance.now()
      if (now - g.t > 160) { g.dx = 0; g.dy = 0; g.axis = null }     // a new gesture
      g.t = now
      g.dx = g.dx * 0.8 + dx; g.dy = g.dy * 0.8 + dy                  // the gesture's recent direction
      if (S.current.axisSnap) {
        const ax = Math.abs(g.dx), ay = Math.abs(g.dy), ratio = Math.min(ax, ay) / Math.max(ax, ay, 1e-6)
        // snap within ~17° of an axis; once snapped, hold it until the gesture turns past ~27°
        if (ratio < (g.axis ? 0.5 : 0.3)) g.axis = ax > ay ? 'x' : 'y'
        else g.axis = null
        if (g.axis === 'x') dy = 0
        if (g.axis === 'y') dx = 0
      }
      const v = view.current
      view.current = { ...v, x: v.x + dx / v.z, y: v.y + dy / v.z }
      lastPan.current = now
      setHover(null)
      apply()
    }
    // a pinch anywhere else (the hover preview, the toolbar, sidebars) must not zoom the page;
    // over the hover preview it zooms the canvas
    const onAnyWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      const t = e.target as HTMLElement
      if (h.contains(t) || t?.closest?.('.chatview')) return
      e.preventDefault()
      if (t?.closest?.('.pop')) {
        const r = h.getBoundingClientRect()
        zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0105)))
      }
    }
    const noPageZoom = (e: Event) => { if (!h.contains(e.target as Node)) e.preventDefault() }
    addEventListener('wheel', onAnyWheel, { passive: false, capture: true })
    document.addEventListener('gesturestart', noPageZoom); document.addEventListener('gesturechange', noPageZoom)
    // Safari reports trackpad pinch as gesture events
    let g0: { z: number; x: number; y: number } | null = null
    const gs = (e: any) => { e.preventDefault(); g0 = { z: view.current.z, x: e.clientX, y: e.clientY } }
    const gc = (e: any) => {
      e.preventDefault(); if (!g0) return
      const r = h.getBoundingClientRect()
      zoomAt(g0.x - r.left, g0.y - r.top, (g0.z * e.scale) / view.current.z)
    }
    const ge = (e: Event) => { e.preventDefault(); g0 = null }
    const ro = new ResizeObserver(() => apply())
    ro.observe(h)
    h.addEventListener('wheel', onWheel, { passive: false })
    h.addEventListener('gesturestart', gs); h.addEventListener('gesturechange', gc); h.addEventListener('gestureend', ge)
    return () => {
      ro.disconnect()
      removeEventListener('wheel', onAnyWheel, { capture: true })
      document.removeEventListener('gesturestart', noPageZoom); document.removeEventListener('gesturechange', noPageZoom)
      h.removeEventListener('wheel', onWheel)
      h.removeEventListener('gesturestart', gs); h.removeEventListener('gesturechange', gc); h.removeEventListener('gestureend', ge)
    }
  }, [byId])                                         // eslint-disable-line react-hooks/exhaustive-deps

  // drag the background to pan
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.card, .pop, button, .ghostcard, .coltitle.opens, .coltitle.renaming, .colgrip')) return
    drag.current = { x: e.clientX, y: e.clientY, vx: view.current.x, vy: view.current.y }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    view.current = { ...view.current, x: d.vx - (e.clientX - d.x) / view.current.z, y: d.vy - (e.clientY - d.y) / view.current.z }
    lastPan.current = performance.now()
    apply()
  }
  const onPointerUp = () => { drag.current = null }

  // keys: f = fit everything, 1 = 100 %
  useEffect(() => {
    if (entered) return
    const onKey = (e: KeyboardEvent) => {
      const h = host.current!
      if (keys.is(e, 'zoom1')) { zoomAt(h.clientWidth / 2, h.clientHeight / 2, 1 / view.current.z) }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [L, entered])                                   // eslint-disable-line react-hooks/exhaustive-deps

  // test hooks: jump the view; animate pan + zoom and report frames per second
  useEffect(() => {
    const w = window as any
    w.__ptGo = (x: number, y: number, z: number) => { view.current = { x, y, z }; apply() }
    w.__ptView = () => ({ ...view.current })
    w.__ptFps = (ms = 2000) => new Promise<{ fps: number; worst: number; frames: number }>(done => {
      const t0 = performance.now(), v0 = { ...view.current }
      let last = t0, worst = 0, frames = 0
      const step = (t: number) => {
        frames++; worst = Math.max(worst, t - last); last = t
        const p = (t - t0) / ms
        const z = v0.z * Math.exp(Math.sin(p * Math.PI * 2) * 0.9)
        view.current = { x: v0.x + p * L.width * 0.6, y: v0.y + Math.sin(p * Math.PI) * 600, z }
        apply()
        if (t - t0 < ms) requestAnimationFrame(step)
        else { view.current = v0; apply(); done({ fps: Math.round((frames * 1000) / (t - t0)), worst: Math.round(worst), frames }) }
      }
      requestAnimationFrame(step)
    })
  }, [L])                                            // eslint-disable-line react-hooks/exhaustive-deps

  // ---- drawing (cards in view and the wires touching them) -------------------------------------
  const shown = useMemo(() => new Set(visible), [visible])
  const wires = L.wires.filter(w => shown.has(w.from) || shown.has(w.to)).map(w => {
    const a = P(w.from), b = P(w.to)
    if (!a || !b) return null
    const ax = a.x + DOT_X, ay = a.y + Math.min(a.h, CARD.line) / 2, bx = b.x + DOT_X, by = b.y + Math.min(b.h, CARD.line) / 2
    const bend = Math.min(60, (by - ay) * 0.6)
    const d = Math.abs(ax - bx) < 0.5 ? `M${ax},${ay}V${by}`
      : w.twig ? `M${ax},${ay}V${by - 12}Q${ax},${by} ${ax + 12},${by}H${bx}`
      : `M${ax},${ay}C${ax},${ay + bend} ${bx},${by - bend} ${bx},${by}`
    const g = byId.get(w.to)?.group
    return <path key={w.to} d={d} data-group={g === byId.get(w.from)?.group ? g : undefined} className={`wire${w.branch && ax !== bx ? ' branch' : ''}${w.spawn ? ' spawn' : ''}`}/>
  })

  // graph mode: a wire between two cards' facing sides, styled by what links them
  const graphWires = !graph ? [] : graph.links.map((l, i) => {
    const a = P(l.from), b = P(l.to)
    if (!a || !b || (!shown.has(l.from) && !shown.has(l.to))) return null
    const ax0 = a.x + CARD_X, bx0 = b.x + CARD_X, acx = ax0 + CARD_W / 2, bcx = bx0 + CARD_W / 2, acy = a.y + a.h / 2, bcy = b.y + b.h / 2
    let d: string
    if (Math.abs(bcx - acx) > (CARD_W + Math.abs(bcy - acy) * 0.6)) {          // side by side: from the facing sides
      const s = bcx > acx ? 1 : -1, x1 = s > 0 ? ax0 + CARD_W : ax0, x2 = s > 0 ? bx0 : bx0 + CARD_W, k = Math.max(60, Math.abs(x2 - x1) / 2)
      d = `M${x1},${acy}C${x1 + s * k},${acy} ${x2 - s * k},${bcy} ${x2},${bcy}`
    } else {                                                                    // above or below
      const s = bcy > acy ? 1 : -1, y1 = s > 0 ? a.y + a.h : a.y, y2 = s > 0 ? b.y : b.y + b.h, k = Math.max(60, Math.abs(y2 - y1) / 2)
      d = `M${acx},${y1}C${acx},${y1 + s * k} ${bcx},${y2 - s * k} ${bcx},${y2}`
    }
    return <path key={`${l.from}>${l.to}>${l.kind}>${i}`} d={d} className={`gwire ${l.kind}`} markerEnd={l.kind === 'read' || l.kind === 'wrote' || l.kind === 'cites' ? 'url(#gw-arrow)' : undefined}><title>{GLABEL[l.kind]}</title></path>
  })

  // citations: from the side of the citing card facing the cited one, to the cited card's facing side
  const citeWires = (cites ?? []).filter(c => c.to && (shown.has(c.from) || shown.has(c.to))).map(c => {
    const a = P(c.from), b = P(c.to!)
    if (!a || !b) return null
    const right = b.x > a.x
    const ax = a.x + CARD_X + (right ? CARD_W : 0), ay = a.y + Math.min(a.h, CARD.line) / 2
    const bx = b.x + CARD_X + (right ? 0 : CARD_W), by = b.y + Math.min(b.h, CARD.line) / 2
    const k = Math.max(40, Math.abs(bx - ax) * 0.4) * (right ? 1 : -1)
    return <g key={`${c.from}>${c.to}`} className="cite"><path d={`M${ax},${ay}C${ax + k},${ay} ${bx - k},${by} ${bx},${by}`} /><circle cx={bx} cy={by} r={3.5} /></g>
  })

  const dots = visible.map(id => {
    const p = P(id), t = byId.get(id)
    if (!p || !t) return null
    const r = t.state !== 'normal' && t.state !== 'hit' ? 2.5 : p.twig ? 4 : t.kind === 'compact' ? 4 : 5
    return <circle key={id} data-group={t.group} cx={p.x + DOT_X} cy={p.y + Math.min(p.h, CARD.line) / 2} r={r}
      className={`dot ${modelBadge(t.models[0])?.hue ?? 'none'} ${t.kind} st-${t.state}`} />
  })

  const [hx0, hx1] = xRange ? xRange.split(':').map(n => +n * LANE_W * 4) : [-Infinity, Infinity]
  // Work: drag a column's title sideways and the column comes along; as soon as the pointer is over
  // another column, that one moves out of the way (the dragged one takes its place), as in any list
  // that rearranges by drag. Everything of the dragged group is moved by one transform each frame:
  // where the pointer wants it, less where the layout (tweening to the new order) has drawn it.
  const colDrag = useRef<{ g: string; off: number; cx: number; wait: Layout | null; edge: number; tried?: string } | null>(null)
  const headLeft = (g: string) => {
    const h = layer.current?.querySelector<HTMLElement>(`.colhead[data-group="${CSS.escape(g)}"]`)
    return h ? parseFloat(h.style.left) : NaN
  }
  const worldX = (clientX: number) => view.current.x + (clientX - (host.current?.getBoundingClientRect().left ?? 0)) / view.current.z
  // the dragged group drawn under the pointer: moved by one transform each, from where the layout (or
  // its tween to the new order) draws it to where the pointer holds it
  const applyDrag = () => {
    const d = colDrag.current, el = layer.current
    if (!d || !el) return
    const now = headLeft(d.g), dx = isNaN(now) ? 0 : worldX(d.cx) + d.off - now
    for (const n of el.querySelectorAll<HTMLElement | SVGElement>(`[data-group="${CSS.escape(d.g)}"]`)) {
      n.style.transform = `translateX(${dx}px)`
      n.classList.add('dragging')
    }
  }
  useLayoutEffect(() => { if (colDrag.current) applyDrag() })      // after each render (the order changed, a tween frame)
  /** Each group's span on the row (its columns, branches included), left to right. */
  const spans = (L: Layout) => {
    const m = new Map<string, [number, number]>()
    for (const c of L.columns) {
      const g = byId.get(c.root)?.group
      if (!g) continue
      const s = m.get(g), a = c.x, b = c.x + c.lanes * LANE_W
      m.set(g, s ? [Math.min(s[0], a), Math.max(s[1], b)] : [a, b])
    }
    const row = [...m].sort((x, y) => x[1][0] - y[1][0])
    // (a column's last lane can reach under the next group's header: each ends where the next begins)
    row.forEach((r, i) => { if (row[i + 1]) r[1][1] = Math.min(r[1][1], row[i + 1][1][0]) })
    return row
  }
  // Moving: the group takes another's place as soon as the pointer is well into it: a narrower
  // neighbour at once, a wider one once the pointer is past the part that would still be under it
  // after the swap (so the two can't trade back and forth). The others slide; the view stays.
  const dragStep = () => {
    const d = colDrag.current
    if (!d || !onMoveGroup) return
    const L = LR.current
    if (d.wait === L) return                           // the last move not laid out yet
    d.wait = null
    const row = spans(L), i = row.findIndex(([g]) => g === d.g)
    if (i < 0) return
    const px = worldX(d.cx), w = row[i][1][1] - row[i][1][0]
    const reach = (k: number) => Math.max(8, (row[k][1][1] - row[k][1][0] - w) / 2 + 8)
    const to = i + 1 < row.length && px > row[i + 1][1][0] + reach(i + 1) ? [row[i + 1][0], true] as const
      : i > 0 && px < row[i - 1][1][1] - reach(i - 1) ? [row[i - 1][0], false] as const : null
    const key = to && `${i}:${to[0]}:${to[1]}`
    if (!to || key === d.tried) return                 // (a move the layout didn't make, across folders: not again)
    d.tried = key!; d.wait = L
    onMoveGroup(d.g, to[0], to[1])
  }
  const dragHead = (e: React.PointerEvent, group: string) => {
    if (e.button !== 0 || !onMoveGroup) return
    e.stopPropagation(); e.preventDefault(); noSelect(true)
    colDrag.current = { g: group, off: headLeft(group) - worldX(e.clientX), cx: e.clientX, wait: null, edge: 0 }
    // near the screen's left or right edge, the view scrolls that way, faster the nearer
    const edgeScroll = () => {
      const d = colDrag.current, h = host.current
      if (!d || !h) return
      const r = h.getBoundingClientRect(), m = 70
      const k = d.cx < r.left + m ? -(r.left + m - d.cx) / m : d.cx > r.right - m ? (d.cx - (r.right - m)) / m : 0
      if (k) {
        view.current = { ...view.current, x: view.current.x + k * 14 / view.current.z }
        apply(); applyDrag(); dragStep()
      }
      d.edge = requestAnimationFrame(edgeScroll)
    }
    colDrag.current.edge = requestAnimationFrame(edgeScroll)
    const move = (ev: PointerEvent) => {
      const d = colDrag.current
      if (!d) return
      d.cx = ev.clientX
      applyDrag(); dragStep()
    }
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up)
      const d = colDrag.current
      colDrag.current = null; noSelect(false)
      if (!d) return
      cancelAnimationFrame(d.edge)
      for (const n of layer.current?.querySelectorAll<HTMLElement | SVGElement>(`[data-group="${CSS.escape(d.g)}"]`) ?? []) { n.style.transform = ''; n.classList.remove('dragging') }
    }
    addEventListener('pointermove', move); addEventListener('pointerup', up)
  }
  // graph: a card moves freely with its title, held under the pointer (no easing); pushed against an
  // edge, the view scrolls and it goes along; where it is dropped is kept
  const dragNode = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return
    e.stopPropagation(); e.preventDefault()
    const h = host.current
    if (!h) return
    noSelect(true)
    const world = (cx: number, cy: number) => { const r = h.getBoundingClientRect(), v = view.current; return { x: v.x + (cx - r.left) / v.z, y: v.y + (cy - r.top) / v.z } }
    const w0 = world(e.clientX, e.clientY)
    let cx = e.clientX, cy = e.clientY, dx = 0, dy = 0, raf = 0, live = true
    movingRef.current = true
    onDragNode?.(id, 'start', 0, 0)
    const step = () => {
      if (!live) return
      const r = h.getBoundingClientRect(), m = 60
      const ex = cx < r.left + m ? -(r.left + m - cx) / m : cx > r.right - m ? (cx - (r.right - m)) / m : 0
      const ey = cy < r.top + m ? -(r.top + m - cy) / m : cy > r.bottom - m ? (cy - (r.bottom - m)) / m : 0
      if (ex || ey) { view.current = { ...view.current, x: view.current.x + ex * 16 / view.current.z, y: view.current.y + ey * 16 / view.current.z }; apply() }
      const w = world(cx, cy), nx = w.x - w0.x, ny = w.y - w0.y
      if (nx !== dx || ny !== dy) { dx = nx; dy = ny; if (onDragNode) onDragNode(id, 'move', dx, dy); else setMoving({ id, dx, dy, base: graphRef.current }) }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    const move = (ev: PointerEvent) => { cx = ev.clientX; cy = ev.clientY }
    const up = () => {
      live = false; noSelect(false)
      removeEventListener('pointermove', move); removeEventListener('pointerup', up)
      cancelAnimationFrame(raf)
      if (onDragNode) { onDragNode(id, 'end', dx, dy); movingRef.current = false }
      else if (Math.abs(dx) + Math.abs(dy) > 2) onPlace?.(id, dx, dy)          // (its new place comes back as `graph`)
      else { movingRef.current = false; setMoving(null) }
    }
    addEventListener('pointermove', move); addEventListener('pointerup', up)
  }
  const headers = L.columns.filter(c => colX(c) + c.lanes * LANE_W > hx0 && colX(c) < hx1).map(c => {
    const root = byId.get(c.root)!
    return (
      <div key={c.root} className={`colhead${(graph ? onPlace : onMoveGroup) ? ' movable' : ''}${moving?.id === c.root ? ' moving' : ''}`} data-group={root.group} style={{ left: graph ? (P(c.root)?.x ?? c.x) : colX(c), top: graph ? (P(c.root)?.y ?? 0) - 84 : -84, ['--cw' as string]: `${c.lanes * LANE_W - 20}px` }}>
        <div className="colhead-in">
          {/* the grip (six dots, over the whole width of the title): drag to move; the title: click to open */}
          {(graph ? onPlace : onMoveGroup) && <div className="colgrip" title={graph ? (onUnpin ? 'Drag to move it (it stays where it is dropped; double-click: let it go)' : 'Drag to move it') : 'Drag to move it left or right'}
            onDoubleClick={graph && onUnpin ? () => onUnpin(c.root) : undefined}
            onPointerDown={graph && onPlace ? e => dragNode(e, c.root) : e => dragHead(e, root.group)}>{GRIP}</div>}
          <div className="coltop"><ItemTitle it={() => {
            const t = trees.find(x => x.id === root.group)
            return { key: `t:${c.root}`, label: treeTitle.get(root.group) ?? root.began ?? root.title, target: { tree: root.group }, ...(t?.doc ? {} : { chat: { adapter: t?.adapter, archived: t?.archived }, forks: forksOf?.(root.group) }) }
          }}>{menu => <span className={`coltitle${onOpenGroup ? ' opens' : ''}`} onContextMenu={menu}
            onClick={onOpenGroup ? e => { e.stopPropagation(); onOpenGroup(root.group) } : undefined}
            title={onOpenGroup ? 'Open at its end (the last card below), ready to write · right click: more' : undefined}>{treeTitle.get(root.group) ?? root.began ?? root.title}</span>}</ItemTitle>
            {onCloseGroup && <button className="colx" title="Close: take it off the canvas (it stays in its folder; the file list opens it again)"
              onClick={e => { e.stopPropagation(); onCloseGroup(root.group) }} onPointerDown={e => e.stopPropagation()}>×</button>}
            <button className="reveal" title="Show its file in the file manager" onPointerDown={e => e.stopPropagation()}
              onClick={e => { e.stopPropagation(); reveal(root.group).catch(() => {}) }}>{REVEAL}</button>
            <button className={`pin${pinned.includes(c.root) ? ' on' : ''}`} title={pinned.includes(c.root) ? 'Unpin this column' : 'Pin this column to the left'}
              onClick={e => { e.stopPropagation(); togglePin(c.root) }} onPointerDown={e => e.stopPropagation()}>{PIN}</button></div>
          <span className="coldate">{when(c.last_ts)}</span>
        </div>
      </div>
    )
  })

  // the folder tree: each folder over the middle of what it holds, wires down to its subfolders and to
  // the headers of its chats
  const dirTree = (() => {
    if (!dirs) return null
    const colOf = new Map<string, number>()
    for (const c of L.columns) { const gr = byId.get(c.root)?.group; if (gr && !colOf.has(gr)) colOf.set(gr, colX(c) + DOT_X) }
    // each folder's row counts up from the headers by what is below it (a folder of documents just
    // above them, its parent a row higher…), not down from the root: no long drop from a shallow
    // folder to headers that deeper folders elsewhere pushed down
    const rowOf = new Map<DirNode, number>()
    const R = (n: DirNode): number => { const r = n.dirs.length ? 1 + Math.max(...n.dirs.map(R)) : 0; rowOf.set(n, r); return r }
    R(dirs.tree)
    const cyN = (n: DirNode) => -(HEAD_H + 22 + (rowOf.get(n) ?? 0) * DIR_ROW)
    // only what is near the screen is drawn (a big library has hundreds of folders)
    const [vx0, vx1] = xRange ? xRange.split(':').map(n => +n * LANE_W * 4) : [-Infinity, Infinity]
    const near = (a: number, b: number) => b >= vx0 && a <= vx1
    const paths: React.ReactNode[] = [], labels: React.ReactNode[] = []
    // a bus under each label spanning what it holds, a drop to each chat's header and to each subfolder's
    // label. Labels slide along their span to stay on screen (placeDirs), and so do the stems and
    // drops that meet them.
    const place = (n: DirNode): [number, number] | undefined => {
      const y = cyN(n) + DIR_LABEL / 2, yb = y + 12
      const spans: [number, number][] = []
      for (const d of n.dirs) {
        const sp = place(d)
        if (!sp) continue
        spans.push(sp)
        if (n.depth === 0) continue
        const ky = cyN(d) - DIR_LABEL / 2
        if (near(sp[0], sp[1])) paths.push(<path key={`${n.path}>${d.path}`} className="dirwire" data-x0={sp[0]} data-x1={sp[1]} data-y={yb} data-yb={ky} d={`M${(sp[0] + sp[1]) / 2},${yb}V${ky}`} />)
      }
      for (const g of n.groups) {
        const x = colOf.get(g)
        if (n.depth === 0) { if (x !== undefined) spans.push([x, x]); continue }
        if (x === undefined) continue
        spans.push([x, x])
        if (near(x, x)) paths.push(<path key={`${n.path}>${g}`} className="dirwire" d={`M${x},${yb}V${-HEAD_H - 2}`} />)
      }
      if (!spans.length) return undefined
      if (n.depth === 0) return [Math.min(...spans.map(s => s[0])), Math.max(...spans.map(s => s[1]))]
      const x0 = Math.min(...spans.map(s => s[0])), x1 = Math.max(...spans.map(s => s[1])), x = (x0 + x1) / 2
      if (!near(x0, x1)) return [x0, x1]
      if (x1 > x0) paths.push(<path key={`${n.path}=`} className="dirwire" d={`M${Math.max(x0, vx0)},${yb}H${Math.min(x1, vx1)}`} />)
      paths.push(<path key={`${n.path}|`} className="dirwire" data-x0={x0} data-x1={x1} data-y={y} data-yb={yb} d={`M${x},${y}V${yb}`} />)
      labels.push(
        <div key={n.path} className={`dirlabel${n.depth === 0 ? ' top' : ''}`} data-x0={x0} data-x1={x1} style={{ left: x, top: `calc(var(--hs) * ${cyN(n)}px)` }}>
          <button title={`${n.path}\nclick: show only the chats in this folder`} onClick={() => onDir?.(n.path)}>{n.name}</button>
        </div>)
      return [x0, x1]
    }
    place(dirs.tree)
    return (
      <div className="dirtree" style={{ top: -HEAD_H }}>
        <svg width={1} height={1} style={{ overflow: 'visible', position: 'absolute', left: 0, top: 0 }}>
          <g style={{ transform: 'scaleY(var(--hs))' }}>{paths}</g>
        </svg>
        {labels}
      </div>
    )
  })()

  // timeline ruler: one continuous line per time row across the columns near the screen, its time
  // labelled only in the columns that have a card at that time
  const timeLines = useMemo(() => {
    if (!settings.timeline) return null
    const near = new Set(inView.split(',').filter(Boolean))
    const rows = new Map<number, { id: string; ts: string; cols: Set<number> }>()
    const cols = new Set<number>()
    for (const p of L.placed.values()) {
      if (near.size && !near.has(p.id)) continue
      cols.add(p.col)
      const t = byId.get(p.id)!
      if (t.state !== 'normal' && t.state !== 'hit') continue    // search: no ruler through the thin lines
      const r = rows.get(p.y) ?? rows.set(p.y, { id: p.id, ts: t.ts, cols: new Set() }).get(p.y)!
      if (t.ts < r.ts) { r.ts = t.ts; r.id = p.id }
      r.cols.add(p.col)
    }
    if (!cols.size) return null
    const x0 = -1e6, x1 = 1e6     // endless: no broken-off ends while a pan waits for the rows to update
    const lines: React.ReactNode[] = [], labels: React.ReactNode[] = []
    let prev = ''
    for (const [y0, r] of [...rows].sort((a, b) => a[0] - b[0])) {
      const label = when(r.ts)
      if (label === prev) continue
      prev = label
      const y = (P(r.id)?.y ?? y0) - GAP / 2
      lines.push(<path key={`l${y0}`} className="tline" d={`M${x0},${y}H${x1}`} />)
      for (const ci of r.cols) {
        const c = L.columns[ci]
        labels.push(<div key={`t${y0}:${c.root}`} className="tlabel" style={{ left: colX(c) - 80, top: y - 7 }}>{label.slice(5)}</div>)
      }
    }
    return { lines, labels }
  }, [L, inView, settings.timeline, byId, tween])  // eslint-disable-line react-hooks/exhaustive-deps

  const cards = visible.map(id => {
    const p = P(id), t = byId.get(id)
    if (!p || !t) return null
    return <Card key={id} t={t} x={p.x + CARD_X} y={p.y} twig={p.twig} band={band} settings={settings} parent={t.parent ? byId.get(t.parent) : undefined}
      commits={commitsByTurn?.get(id)} onCommit={onCommit}
      sel={selected === id} lit={lit === id} onHover={rect => hoverCard(id, rect)} hovered={hover?.id === id} onOpen={onOpen} onFold={onFold} />
  })

  // under the last card of each tree's main line, a dashed ghost bubble: a click opens the chat with
  // its prompt focused
  const ends = useMemo(() => {
    const last = new Map<number, Placed>()
    for (const p of L.placed.values()) if (p.lane === 0 && !p.twig && (!last.get(p.col) || p.y > last.get(p.col)!.y)) last.set(p.col, p)
    return [...last.values()].map(p => p.id)
  }, [L])
  const ghosts = ends.filter(id => shown.has(id)).map(id => {
    const p = P(id), t = byId.get(id)
    if (!p || !t || (t.kind as string) === 'draft' || (t.state !== 'normal' && t.state !== 'hit')) return null
    return <div key={`g${id}`} className="ghostcard" data-group={t.group} style={{ left: p.x + CARD_X, top: p.y + p.h + GAP, width: CARD_W }}
      title="Continue this chat" onClick={e => { e.stopPropagation(); onOpen(t, { mode: 'full', focus: t.last, compose: true, from: (e.currentTarget as HTMLElement).getBoundingClientRect() }) }}>
      <span>Continue…</span></div>
  })

  // ---- timeline scrubber (SPEC §4.5): the time under the pointer; a scroll over it steps row by row --
  const [scrub, setScrub] = useState<string | null>(null)
  const scrubBox = useRef<HTMLDivElement>(null)
  const scrubRow = useRef(-1)
  const rowAt = (wy: number) => {                   // the row whose band holds world y
    let best = -1, top = -Infinity
    for (const [r, y] of LR.current.rowY ?? []) if (y <= wy && y > top) { best = r; top = y }
    return best
  }
  const tsOf = (row: number) => tl.current?.stamps[row]
  const onScrubMove = (e: React.MouseEvent) => {
    if (!settings.timeline || !host.current) return
    const v = view.current, wy = (e.clientY - host.current.getBoundingClientRect().top) / v.z + v.y
    const r = rowAt(wy)
    scrubRow.current = r
    const ts = r >= 0 ? tsOf(r) ?? null : null
    setScrub(prev => (prev === ts ? prev : ts))
  }
  useEffect(() => {
    const el = scrubBox.current
    if (!el) return
    let acc = 0
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const h = host.current, rowY = LR.current.rowY
      if (!h || !rowY?.size) return
      acc += (Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX) * (e.deltaMode ? 16 : 1)
      const n = Math.trunc(acc / 24)
      if (!n) return
      acc -= n * 24
      const rows = [...rowY.keys()].sort((a, b) => a - b)
      const v = view.current, mid = v.y + h.clientHeight / 2 / v.z
      const from = scrubRow.current >= 0 && rowY.has(scrubRow.current) ? scrubRow.current : rowAt(mid)
      const i = Math.max(0, Math.min(rows.length - 1, rows.indexOf(from) + n))
      const r = rows[i]
      scrubRow.current = r
      view.current = { ...v, y: rowY.get(r)! - h.clientHeight / 2 / v.z }   // that row to the middle
      setHover(null); apply()
      setScrub(tsOf(r) ?? null)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [settings.timeline, entered])                // eslint-disable-line react-hooks/exhaustive-deps

  const h = hover && settings.hoverPreview && !entered && byId.get(hover.id)
  return (
    <>
      <div ref={host} className={`canvas ${band}${settings.dotGrid ? ' grid' : ''}${entered ? ' entered' : ''}`}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onMouseMove={onScrubMove}>
        <div ref={layer} className="layer">
          {band !== 'far' && band !== 'low' && !graph && ghosts}
          {/* zero-size with overflow: a world-sized SVG (tens of thousands of px) can exhaust GPU memory */}
          <svg className="wires" width={1} height={1} style={{ overflow: 'visible', position: 'absolute', left: 0, top: 0 }}>
            {timeLines?.lines}{wires}{dots}
          </svg>
          {timeLines?.labels}
          {/* citations too run behind the cards, and under the stuck folder tree and titles */}
          {graphWires.length > 0 && <svg className="wires gwires" width={1} height={1} style={{ overflow: 'visible', position: 'absolute', left: 0, top: 0 }}>
            <defs><marker id="gw-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,1L9,5L0,9z" /></marker></defs>
            {graphWires}</svg>}
          {citeWires.length > 0 && <svg className="wires cites" width={1} height={1} style={{ overflow: 'visible', position: 'absolute', left: 0, top: 0 }}>{citeWires}</svg>}
          {/* pages' thumbnails as wide as the zoom shows them: far out, small ones load fast */}
          <ThumbW.Provider value={band === 'far' || band === 'low' ? 200 : band === 'mid' ? 400 : 800}>{cards}</ThumbW.Provider>
          {/* (keys: one element reused for both kept the shift that sticks the columns' titles to the top,
              which put the graph's titles that far below their cards) */}
          {graph ? <div key="graph" className="graphheads">{headers}<div ref={stick} /><div ref={fade} /></div>
            : <div key="cols" ref={stick} className="sticktop">
                <div ref={fade} className="stickfade" />
                {dirTree}
                {headers}
              </div>}
        </div>
      </div>
      {settings.timeline && !entered && <div ref={scrubBox} className="scrubber" title="The time under the pointer. Scroll here to step through time row by row">
        {scrub ? when(scrub) : 'time'}</div>}
      {h && hover && <Popover turn={h} rect={hover.rect} z={view.current.z} onOpen={onOpen} onLeave={() => setHover(null)} />}
    </>
  )
}

/** A turn's text, for its card's copy: its messages as markdown; a PDF page as MinerU reads it. */
async function turnText(t: Item): Promise<string> {
  const path = await getPath(t.tree, t.last)
  const i = path.findIndex(n => n.id === t.first)
  const nodes = path.slice(i < 0 ? 0 : i)
  const text = nodes.filter(n => n.kind === 'message').map(n => n.content.flatMap(b => (b.t === 'text' ? [b.md] : b.t === 'code' ? [b.src] : [])).join('\n\n')).filter(Boolean).join('\n\n')
  const pg = nodes.flatMap(n => n.content).find((c): c is Extract<typeof c, { t: 'page' }> => c.t === 'page' && /\.pdf$/i.test(c.path))
  return pg ? pageMarkdown(pg.path, pg.page, text) : text
}

function Card({ t, x, y, twig, band, settings, parent, sel, lit, hovered, commits, onCommit, onHover, onOpen, onFold }: {
  t: Item; x: number; y: number; twig: boolean; band: Band; settings: Settings; parent?: Item; sel: boolean; lit?: boolean; hovered: boolean
  commits?: string[]; onCommit?: (sha: string) => void
  onHover: (r: DOMRect | null) => void; onOpen: CanvasProps['onOpen']; onFold: CanvasProps['onFold']
}) {
  const badge = modelBadge(t.models[0])
  const showBadge = badge && (!parent || parent.models[0] !== t.models[0])
  const rich = t.vis.length > 0
  const thin = t.state !== 'normal' && t.state !== 'hit'   // search: no match here
  const full = twig ? CARD_W - INDENT : CARD_W
  // a thin line as long as the title would be, never shorter than a fifth of a card
  const w = thin ? Math.min(full, Math.max(CARD_W * 0.2, 24 + (t.title?.length ?? 0) * 6.4)) : full
  const open = (e: React.MouseEvent, focus?: string) => {
    e.stopPropagation()
    const el = (e.currentTarget as HTMLElement).closest('.card') as HTMLElement
    onOpen(t, { mode: 'full', focus, from: el.getBoundingClientRect() })
  }
  return (
    <div className={`card ${t.kind} st-${t.state}${t.shell ? ' shell' : ''}${t.inferred ? ' inferred' : ''}${twig ? ' twig' : ''}${sel ? ' sel' : ''}${lit ? ' lit' : ''}`} data-id={t.id} data-group={t.group}
      style={{ left: x, top: y, height: t.h, width: w }}
      onMouseEnter={e => onHover((e.currentTarget as HTMLElement).getBoundingClientRect())}
      onMouseMove={e => { if (!hovered && (e.movementX || e.movementY)) onHover((e.currentTarget as HTMLElement).getBoundingClientRect()) }}
      onMouseLeave={e => { if (!(e.relatedTarget as HTMLElement | null)?.closest?.('.pop')) onHover(null) }}
      onClick={e => open(e)}>
      {t.fold === 'folded' && !thin && <button className="fold" title={t.fold === 'folded' ? 'Show the turns before this compaction' : 'Fold them away again'}
        onClick={e => { e.stopPropagation(); onFold(t.id, t.fold === 'folded') }}>{t.fold === 'folded' ? '+ expand' : '− collapse'}</button>}
      {band !== 'far' && !thin && <>
        <div className="line">
          <span className="title">{t.title || <i>(empty)</i>}</span>
          {t.fold && <button className="foldin" title={t.fold === 'folded' ? 'Show the turns before this compaction' : 'Fold them away again'}
            onClick={e => { e.stopPropagation(); onFold(t.id, t.fold === 'folded') }}>{t.fold === 'folded' ? '⊕ expand' : '⊖ collapse'}</button>}
          {t.spawn && <span className={`spawned ${t.spawn === 'cli?' ? 'guess' : ''}`} title={SPAWN_TITLE[t.spawn]}>{SPAWN_LABEL[t.spawn]}</span>}
          {t.sticky && <span className="spawned" title={`a sticky note on: “${t.sticky.quote.slice(0, 120)}”`}>🗒</span>}
          {commits && commits.length > 0 && <span className="commitchip" title={`made ${commits.length} commit(s): open the diff`}
            onClick={e => { e.stopPropagation(); onCommit?.(commits[0]) }}>⎇ {commits.length > 1 ? commits.length : commits[0].slice(0, 7)}</span>}
          {showBadge && !settings.cardMeta && <span className={`badge ${badge.hue}`}>{badge.label}</span>}
        </div>
        {settings.cardMeta && <div className="meta">
          <span className={t.inferred ? 'inferred' : undefined} title={t.inferred ? 'Time inferred on import (not recorded)' : undefined}>{t.inferred ? '≈ ' : ''}{when(t.ts).slice(5)}</span>
          {badge && <span className={`badge ${badge.hue}`}>{badge.label}</span>}
          {t.tools > 0 && <span title="tool calls">⚒ {t.tools}</span>}
        </div>}
        {rich && <Preview vis={t.vis} tree={t.tree} onOpen={node => (e: React.MouseEvent) => open(e, node)} />}
        {band !== 'low' && <CardCopy title="Copy this turn (a page: its text with the equations as LaTeX)" get={() => turnText(t)} />}
      </>}
    </div>
  )
}

/** A card's (or the minimap's) preview box: its first visual, or several equations stacked, each
 *  opening the chat at its own message; a count when there are more than it shows. */
export function Preview({ vis, tree, live = true, width, className = 'cvis', onOpen }: {
  vis: PVisual[]; tree: string; live?: boolean; width?: number; className?: string
  onOpen?: (node: string) => (e: React.MouseEvent) => void
}) {
  const p = previewOf(vis, width)
  if (!p.shown.length) return null
  return (
    <div className={`${className}${p.grid ? ` vgrid g${p.grid}` : p.shown.length > 1 ? ' stack' : ''}`} style={{ height: p.h - 12 }} onClick={onOpen?.(p.shown[0].node)}>
      {p.grid ? p.shown.map((v, i) => <div key={i} className="vcell" onClick={e => { e.stopPropagation(); onOpen?.(v.node)(e) }}><VisualView v={v} tree={tree} live={live} /></div>)
        : p.shown.length === 1 ? <VisualView v={p.shown[0]} tree={tree} live={live} />
        : p.shown.map((v, i) => <div key={i} className="vstack-item" style={{ height: p.hs[i] }}
            onClick={e => { e.stopPropagation(); onOpen?.(v.node)(e) }}><VisualView v={v} tree={tree} live={live} /></div>)}
      {vis.length > p.shown.length && <span className="vcount">{p.shown.length > 1 ? `${p.shown.length} of ${vis.length}` : `1 / ${vis.length}`}</span>}
    </div>
  )
}

/** One rich output: an image, a markdown file written, a widget (sandboxed), or a file. */
export function VisualView({ v, tree, live = true }: { v: PVisual; tree: string; live?: boolean }) {
  switch (v.k) {
    case 'image': return <img className="vimg" src={blobUrl(v.blob, v.mime)} alt="" loading="lazy" draggable={false} />
    case 'md': return <div className="vmd"><div className="vname">📄 {v.name}</div><Md text={v.text} plain /></div>
    case 'widget': return live
      ? <PageDoc className="vwidget" title={v.title} src={pageUrl(tree, v.node, v.i)} />
      : <div className="vwidget stub">◳ {v.title.replace(/_/g, ' ')}</div>
    case 'file': return <div className="vfile">📎 {v.name}</div>
    case 'eq': return <EqView tex={v.tex} />
    case 'page': return <PdfThumb path={v.path} page={v.page} />
    case 'fence': return live ? <div className="vfence"><Fence lang={v.lang} src={v.src} fill /></div>
      : <div className="vwidget stub">{v.lang === 'mermaid' ? '◇ diagram' : v.lang === 'html-widget' ? '◳ widget' : '▥ chart'}</div>
    case 'table': return <div className="vmd vtable"><Md text={v.md} plain /></div>
    case 'code': return <pre className="vcode"><Highlighted src={v.src} lang={v.lang} /></pre>
    case 'crop': return <CropView v={v} />
  }
}

/** A figure, table or equation cut from a document's page (a blank box while the page is read). */
function CropView({ v }: { v: Crop }) {
  if (v.region === 'wait') return <div className="pdfthumb wait">p. {v.page}</div>
  return <CropImg v={v} />
}
function CropImg({ v }: { v: Crop }) {
  const dpr = Math.min(3, devicePixelRatio || 1)
  const eq = v.region === 'eq', w = eqCropW(v, CARD.w)
  const src = useCrop(v.path, v.page, v.r, Math.ceil((eq ? w : CARD.w) * dpr))
  if (src === 'error') return <div className="vfile">📄 p. {v.page} (could not be drawn)</div>
  if (!src) return <div className="pdfthumb wait" />
  return eq ? <div className="vcrop-eq"><img src={src} alt="" draggable={false} style={{ width: w }} /></div>
    : <img className={`vimg vcrop ${v.region}`} src={src} alt="" draggable={false} />
}

/** An equation in a preview box. Separate equations on one line go on lines of their own (at the gap
 *  between them, never inside one); one still too wide breaks before its relations, each continued line
 *  led by its relation; then the whole is scaled down to fit. */
export function EqView({ tex }: { tex: string }) {
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const b = box.current, el = inner.current
    if (!b || !el) return
    const put = (host: HTMLElement, t: string, cls: string) => {
      const u = document.createElement('span'); u.className = cls
      try { katex.render(`\\displaystyle ${t}`, u, { displayMode: false, throwOnError: false, strict: false }) } catch { u.textContent = t }
      host.appendChild(u); return u
    }
    const draw = () => {
      el.textContent = ''; el.style.transform = ''
      const W = b.clientWidth - 8
      for (const c of eqChunks(tex)) {
        const u = put(el, c, 'veq-u')
        const pieces = eqRelPieces(c)
        if (u.scrollWidth > W / 0.8 && pieces.length > 1) {          // too wide unless shrunk a lot: before its relations
          u.textContent = ''; u.classList.add('rel')
          pieces.forEach((p, i) => put(u, p, i ? 'veq-p cont' : 'veq-p'))
        }
      }
      // (the widest line, measured by its parts: a centred box doesn't count what overflows on its left)
      const parts = [...el.querySelectorAll<HTMLElement>('.veq-u:not(.rel), .veq-p')]
      const wide = Math.max(1, ...parts.map(p => p.scrollWidth))
      const s = Math.min(1, W / wide, (b.clientHeight - 4) / el.scrollHeight)
      el.style.transform = s < 1 ? `scale(${s})` : ''
    }
    draw()
    document.fonts?.ready.then(draw)
  }, [tex])
  return <div className="veq" ref={box}><div className="veq-in" ref={inner} /></div>
}

const turnCache = new Map<string, Promise<PathNode[]>>()

/** Hover: the card grows into a preview of that turn — prompt, answer, a gallery of its visuals.
 *  It scrolls (no scrollbar; the text fades at whichever edge has more), and scales with the zoom
 *  when the canvas is closer than 100 %, so it is never smaller than the card it grew from. */
function Popover({ turn, rect, z, onOpen, onLeave }: { turn: Item; rect: DOMRect; z: number; onOpen: CanvasProps['onOpen']; onLeave: () => void }) {
  const [nodes, setNodes] = useState<PathNode[] | null>(null)
  const [fade, setFade] = useState({ top: false, bottom: true })
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    const key = turn.id
    if (!turnCache.has(key)) turnCache.set(key, getTurn(turn.tree, turn.first, turn.last).catch(e => { turnCache.delete(key); throw e }))
    turnCache.get(key)!.then(n => live && setNodes(n), () => {})
    return () => { live = false }
  }, [turn])
  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    const top = el.scrollTop > 2, bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 2
    setFade(f => (f.top === top && f.bottom === bottom ? f : { top, bottom }))
  }
  useLayoutEffect(onScroll, [nodes])
  // vertically: as near the middle of the window as it can be while still covering its card
  const box = useRef<HTMLDivElement>(null)
  const [ph, setPh] = useState(0)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setPh(el.offsetHeight * Math.max(1, z)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [z])

  const s = Math.max(1, z)
  const hi = rect.top - 8 * s, lo = Math.min(hi, rect.bottom - ph + 8 * s)
  const inWin = Math.min(Math.max(innerHeight / 2 - ph / 2, 8), Math.max(8, innerHeight - ph - 8))
  const top = ph ? Math.min(hi, Math.max(lo, inWin)) : hi
  const w = Math.max(rect.width / s, 460)
  // beside its card, on the side with more room (overlapping it only when neither side has enough)
  const GAP = 12, PW = (w + 16) * s
  const right = innerWidth - rect.right >= rect.left
  const left = Math.max(8, Math.min(innerWidth - PW - 8, right ? rect.right + GAP : rect.left - GAP - PW))
  // an invisible bridge over the gap, part of the preview: the pointer can cross from the card to it
  const y0 = Math.min(rect.top, top), y1 = Math.max(rect.bottom, top + (ph || rect.height))
  const bx0 = right ? Math.min(rect.right - 4, left) : left + PW, bx1 = right ? left : Math.max(rect.left + 4, left + PW)
  const bridge = bx1 > bx0 && <div className="pop-bridge" onClick={e => e.stopPropagation()} style={{ left: (bx0 - left) / s, width: (bx1 - bx0) / s, top: (y0 - top) / s, height: (y1 - y0) / s }} />
  const badge = modelBadge(turn.models[0])
  // (a seeded prompt: the user's own words, not the context it carried)
  const raw = nodes?.[0]?.role === 'user' ? text(nodes[0]) : '', prompt = splitSeed(raw).seed ? stickyQuestion(raw) : raw
  const answers = (nodes ?? []).slice(prompt ? 1 : 0).filter(n => n.role === 'assistant').map(text).filter(Boolean)
  const open = (e: React.MouseEvent, o: Partial<OpenOpts> = {}) => {
    e.stopPropagation()
    onOpen(turn, { mode: 'full', from: rect, ...o })
  }
  // a document's page: one line of its text, then the page itself at full width
  const page = turn.visuals.find(v => v.k === 'page')
  if (page && page.k === 'page') {
    const line = (prompt || turn.preview || turn.title).replace(/\s+/g, ' ').trim()
    const ar = page.ar ?? 1.294
    return (
      <div ref={box} className="pop pagepop" style={{ left, top, width: w + 16, transform: `scale(${s})` }}
        onMouseLeave={onLeave} onClick={e => open(e)}>
        {bridge}
        <button className="half" title="Open beside the canvas" onClick={e => open(e, { mode: 'half' })}>◧</button>
        <div className="pop-line" title={line}>{line}</div>
        <div className="pop-page" style={{ height: `min(${Math.round(w * ar)}px, ${Math.round(82 / s)}vh - 56px)` }}><ThumbW.Provider value={800}><PdfThumb path={page.path} page={page.page} /></ThumbW.Provider></div>
      </div>
    )
  }
  return (
    <div ref={box} className="pop" style={{ left, top, width: w + 16, transform: `scale(${s})`, maxHeight: `${72 / s}vh` }}
      onMouseLeave={onLeave} onClick={e => open(e)}>
      {bridge}
      <button className="half" title="Open beside the canvas" onClick={e => open(e, { mode: 'half' })}>◧</button>
      <div ref={scroller} className={`pop-scroll${fade.top ? ' ft' : ''}${fade.bottom ? ' fb' : ''}`} onScroll={onScroll}>
        {prompt ? <div className="pop-prompt"><Md text={prompt} /></div> : <div className="title">{turn.title}</div>}
        <div className="meta">
          <span>{when(turn.ts)}</span>
          {badge && <span className={`badge ${badge.hue}`}>{turn.models.map(m => modelBadge(m)!.label).join(' → ')}</span>}
          {turn.tools > 0 && <span>⚒ {turn.tools} tool calls</span>}
          {turn.spawn && <span className="spawned">{SPAWN_TITLE[turn.spawn]}</span>}
        </div>
        {nodes ? answers.map((a, i) => <Md key={i} text={a} agent />) : <div className="preview">{turn.preview}</div>}
      </div>
      {turn.visuals.length > 0 && (
        <div className="gallery" onWheel={e => e.stopPropagation()}>
          {slidesOf(turn.visuals, w).map((sl, i) => sl.items.length === 1 && !isSmall(sl.items[0])
            ? <div key={i} className="gitem" onClick={e => open(e, { focus: sl.items[0].node })}><VisualView v={sl.items[0]} tree={turn.tree} /></div>
            : <div key={i} className="gitem gstack">{sl.items.map((v, k) => (
                <div key={k} className="vstack-item" style={{ height: sl.hs[k] }} onClick={e => open(e, { focus: v.node })}><VisualView v={v} tree={turn.tree} /></div>))}</div>)}
        </div>
      )}
    </div>
  )
}

const text = (n: PathNode) => n.content.filter(b => b.t === 'text').map(b => (b as { md: string }).md).join('\n\n').trim()

// ---- relayout tween ---------------------------------------------------------------------------
const TWEEN_MS = 500
const ease = (t: number) => 1 - (1 - t) ** 3
/** Positions as drawn at some moment (a layout, or a tween part-way). */
interface Frozen { placed: Map<string, { x: number; y: number }>; cols: Map<string, number> }
function at(from: Frozen, to: Layout, id: string, t: number) {
  const b = to.placed.get(id)
  if (!b) return undefined
  const a = from.placed.get(id)
  if (!a || t >= 1) return b
  const e = ease(t)
  return { ...b, x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e }
}
function freeze(from: Frozen | Layout, to: Layout, t: number): Frozen {
  const f: Frozen = 'cols' in from ? from : { placed: from.placed, cols: new Map(from.columns.map(c => [c.root, c.x])) }
  if (t >= 1 && f.placed === to.placed) return f
  const placed = new Map<string, { x: number; y: number }>()
  for (const id of to.placed.keys()) placed.set(id, at(f, to, id, t)!)
  const cols = new Map(to.columns.map(c => { const a = f.cols.get(c.root); return [c.root, a === undefined ? c.x : a + (c.x - a) * ease(t)] }))
  return { placed, cols }
}

/** While something is dragged: no text is selected along the way (and any selection made is dropped). */
function noSelect(on: boolean) {
  document.body.classList.toggle('dragging-ui', on)
  if (on) getSelection()?.removeAllRanges()
}
