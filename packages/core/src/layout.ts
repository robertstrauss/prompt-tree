// Git-graph layout (SPEC §4.1). Pure and deterministic: no node can be dragged, a tree always looks
// the same. Each root is a column; a turn sits one row below its parent; the main child (`main`, see
// mainline.ts; else the one with the most descendants) carries on in the parent's lane, the others start lanes to the right; freed lanes are reused.
//
//   row(t)  = depth of t in its column
//   lane(b) = lowest lane > lane(parent branch) that is free over the rows the branch (and the wire
//             leaving its parent) occupies

export interface LayoutItem { id: string; parent: string | null; ts: string; spawn?: unknown; main?: boolean; h?: number; gap?: number }   // spawn: started by another agent; h: card height; gap: below it

export interface Placed { id: string; col: number; lane: number; row: number; x: number; y: number; h: number; twig: boolean }
export interface Wire { from: string; to: string; branch: boolean; spawn: boolean; twig: boolean }   // branch: leaves to another lane; spawn: drawn dashed
export interface Column { root: string; x: number; lanes: number; rows: number; last_ts: string; y1: number }

export interface Layout {
  placed: Map<string, Placed>
  wires: Wire[]
  columns: Column[]
  width: number
  height: number
  /** Timeline: each row's top (rows are shared by every column, and by anything aligned to them). */
  rowY?: Map<number, number>
}

export interface LayoutOptions {
  laneW?: number
  rowH?: number          // default card height plus gap (items without `h`)
  gap?: number           // vertical gap between rows
  colGap?: number
  pinned?: string[]
  /** Columns sort by this first (lower left), then by most recent activity. */
  colRank?: (rootId: string) => number
  /** Single-turn side branches sit indented under their parent, stacked, pushing the rest down. */
  twigs?: boolean
  indent?: number
  /** Timeline: an item's row (shared by every column), instead of its depth. */
  rowOf?: (id: string) => number | undefined
  /** Timeline: rows that must exist with at least this height, though no item sits in them (e.g. commits). */
  minRows?: Map<number, number>
  /** Timeline: which items size the shared rows (default all). Items left out (off screen) still sit
   *  at their row's top but don't stretch it, so a tall card far away can't open a gap on screen. */
  sizes?: (id: string) => boolean
}

export function layout(items: LayoutItem[], o: LayoutOptions = {}): Layout {
  const laneW = o.laneW ?? 300, rowH = o.rowH ?? 72, gap = o.gap ?? 12, colGap = o.colGap ?? 80, indent = o.indent ?? 0
  const byId = new Map(items.map(t => [t.id, t]))
  const kids = new Map<string, LayoutItem[]>()
  const roots: LayoutItem[] = []
  for (const t of items) {
    const p = t.parent && byId.has(t.parent) ? t.parent : null
    if (p) (kids.get(p) ?? kids.set(p, []).get(p)!).push(t)
    else roots.push(t)
  }
  // the child with the most descendants carries on in the lane (a dead-end retry or an error stub
  // must not push the real conversation sideways); ties: earliest first
  const size = new Map<string, number>()
  const sizeOf = (root: LayoutItem) => {
    const stack: [LayoutItem, boolean][] = [[root, false]]
    while (stack.length) {
      const [t, done] = stack.pop()!
      if (done) { size.set(t.id, 1 + (kids.get(t.id) ?? []).reduce((s, k) => s + (size.get(k.id) ?? 0), 0)); continue }
      if (size.has(t.id)) continue
      size.set(t.id, 0)                                   // visiting (a repeated id counts once)
      stack.push([t, true])
      for (const k of kids.get(t.id) ?? []) if (!size.has(k.id)) stack.push([k, false])
    }
  }
  roots.forEach(sizeOf)
  // (a session another agent started never carries on its parent's lane: it is always a side branch)
  // (the chat's main line goes first whatever is folded or hidden, so it is always under the title)
  const order = (a: LayoutItem, b: LayoutItem) => +!!a.spawn - +!!b.spawn || +!!b.main - +!!a.main
    || (size.get(b.id) ?? 0) - (size.get(a.id) ?? 0) || (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1)
  for (const k of kids.values()) k.sort(order)
  const isTwig = (k: LayoutItem) => !!o.twigs && !(kids.get(k.id)?.length)

  // per column: branches (chains along the main child, with twigs inline), rows, most recent activity
  interface Entry { t: LayoutItem; from?: LayoutItem; twig: boolean; row: number }
  interface Branch { items: Entry[]; parent?: LayoutItem; parentBranch?: Branch; start: number; end: number; lane: number; ts: string }
  const cols = roots.map(root => {
    const branches: Branch[] = []
    const depth = new Map<string, number>()       // also the visited set: a repeated id can't loop
    const rowOf = (t: LayoutItem) => o.rowOf?.(t.id) ?? depth.get(t.id)!
    let last = root.ts
    const grow = (first: LayoutItem, parent: LayoutItem | undefined, parentBranch: Branch | undefined) => {
      const b: Branch = { items: [], parent, parentBranch, start: 0, end: 0, lane: -1, ts: first.ts }
      branches.push(b)
      const pending: [LayoutItem, LayoutItem][] = []
      let d = parent ? depth.get(parent.id)! : -1
      const add = (t: LayoutItem, from: LayoutItem | undefined, twig: boolean) => {
        depth.set(t.id, ++d)
        b.items.push({ t, from, twig, row: 0 })
        if (t.ts > last) last = t.ts
      }
      for (let t: LayoutItem | undefined = first, from = parent; t && !depth.has(t.id); ) {
        add(t, from, false)
        const ks: LayoutItem[] = kids.get(t.id) ?? []
        const main = ks[0] && !ks[0].spawn ? ks[0] : undefined
        for (const k of main ? ks.slice(1) : ks) {
          if (depth.has(k.id)) continue
          if (isTwig(k)) add(k, t, true)
          else pending.push([k, t])
        }
        from = t
        t = main
      }
      for (const e of b.items) e.row = rowOf(e.t)
      b.start = parent ? rowOf(parent) : b.items[0].row
      b.end = Math.max(...b.items.map(e => e.row))
      for (const [k, p] of pending) if (!depth.has(k.id)) grow(k, p, b)   // after the main line, so its depths are known
    }
    grow(root, undefined, undefined)
    return { root, branches, last }
  })

  // columns: pinned first, then by rank (the directory tree), then most recent activity
  const pin = new Set(o.pinned ?? [])
  const rk = (id: string) => o.colRank?.(id) ?? 0
  cols.sort((a, b) => (+pin.has(b.root.id) - +pin.has(a.root.id)) || rk(a.root.id) - rk(b.root.id) || (a.last > b.last ? -1 : a.last < b.last ? 1 : a.root.id < b.root.id ? -1 : 1))

  // row heights: per column, or shared by all columns on a timeline
  const hOf = (t: LayoutItem) => t.h ?? rowH - gap
  const gOf = (t: LayoutItem) => t.gap ?? gap
  type Row = { h: number; g: number }
  const rowTops = (rows: Map<number, Row>) => {        // row → size  ⇒  row → top
    const top = new Map<number, number>()
    let y = 0
    for (const r of [...rows.keys()].sort((a, b) => a - b)) { const { h, g } = rows.get(r)!; top.set(r, y); y += h + g }
    return { top, end: y }
  }
  const heights = (cs: typeof cols, counts: (id: string) => boolean = () => true) => {
    const rows = new Map<number, Row>()
    for (const c of cs) for (const b of c.branches) for (const e of b.items) {
      const r = rows.get(e.row)
      if (!counts(e.t.id)) { if (!r) rows.set(e.row, { h: 0, g: 0 }); continue }
      // a row's gap: the largest its items ask for (thin search lines sit close together)
      rows.set(e.row, r && (r.h || r.g) ? { h: Math.max(r.h, hOf(e.t)), g: Math.max(r.g, gOf(e.t)) } : { h: hOf(e.t), g: gOf(e.t) })
    }
    return rows
  }
  const shared = o.rowOf ? rowTops((() => {
    const rows = heights(cols, o.sizes)
    for (const [r, h] of o.minRows ?? []) { const x = rows.get(r); rows.set(r, { h: Math.max(x?.h ?? 0, h), g: Math.max(x?.g ?? 0, gap) }) }
    return rows
  })()) : null

  const placed = new Map<string, Placed>()
  const wires: Wire[] = []
  const columns: Column[] = []
  let x0 = 0, height = 0
  cols.forEach((c, ci) => {
    // lanes: branches nearer the top (then earlier) first, so they sit closest to their parent
    // Off the timeline, branches are independent: each stacks its own cards from just below the turn it
    // leaves (a short card is not stretched to the height of a tall one in a neighbouring lane), and
    // lanes are kept apart by the space branches take up, not by rows.
    const yOf = new Map<string, number>(), span = new Map<Branch, [number, number]>()
    let yEnd = 0
    if (!shared) for (const b of c.branches) {             // (a branch's parent's branch comes before it)
      const py = b.parent ? yOf.get(b.parent.id) : undefined
      let y = b.parent && py !== undefined ? py + hOf(b.parent) + gOf(b.parent) : 0
      for (const e of b.items) { yOf.set(e.t.id, y); y += hOf(e.t) + gOf(e.t) }
      span.set(b, [py ?? 0, y]); yEnd = Math.max(yEnd, y)
    }
    const startOf = (b: Branch) => (shared ? b.start : span.get(b)![0]), endOf = (b: Branch) => (shared ? b.end : span.get(b)![1] - 1)
    const lanes: [number, number][][] = []          // per lane: occupied [from, to] intervals (rows; off the timeline, y)
    const free = (l: number, a: number, z: number) => (lanes[l] ?? []).every(([s, e]) => z < s || a > e)
    // (by start row, then by the parent's lane, so a branch off the main line is placed before
    // branches off its neighbours; parents always start higher, so their lanes are known)
    const byStart = new Map<number, Branch[]>()
    for (const b of c.branches) (byStart.get(startOf(b)) ?? byStart.set(startOf(b), []).get(startOf(b))!).push(b)
    const place = (b: Branch) => {
      let l = b.parentBranch ? b.parentBranch.lane + 1 : 0
      while (!free(l, startOf(b), endOf(b))) l++
      b.lane = l
      ;(lanes[l] ??= []).push([startOf(b), endOf(b)])
    }
    for (const s of [...byStart.keys()].sort((a, b) => a - b)) {
      const group = byStart.get(s)!
      group.filter(b => !b.parentBranch).forEach(place)                     // the root
      group.filter(b => b.parentBranch)
        .sort((a, b) => a.parentBranch!.lane - b.parentBranch!.lane || (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))
        .forEach(place)
    }
    const { top, end } = shared ?? { top: new Map<number, number>(), end: yEnd }
    let rows = 0
    for (const b of c.branches) {
      b.items.forEach((e, i) => {
        rows = Math.max(rows, e.row + 1)
        placed.set(e.t.id, { id: e.t.id, col: ci, lane: b.lane, row: e.row, x: x0 + b.lane * laneW + (e.twig ? indent : 0),
                             y: shared ? top.get(e.row)! : yOf.get(e.t.id)!, h: hOf(e.t), twig: e.twig })
        if (e.from) wires.push({ from: e.from.id, to: e.t.id, branch: !i, spawn: !!e.t.spawn && (!i || e.twig), twig: e.twig })
      })
    }
    columns.push({ root: c.root.id, x: x0, lanes: lanes.length, rows, last_ts: c.last, y1: end })
    x0 += lanes.length * laneW + colGap
    height = Math.max(height, end)
  })
  return { placed, wires, columns, width: Math.max(0, x0 - colGap), height, ...(shared ? { rowY: shared.top } : {}) }
}
