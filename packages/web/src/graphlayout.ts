// Graph mode's layout: one card per chat or document, placed by a force simulation (linked cards pull
// together, all cards push apart, each folder's cards gather), then nudged until no two overlap.
// Deterministic (no randomness), and cards placed before keep their places: only new ones move, so
// opening the graph again, or a new chat appearing, doesn't reshuffle what you know.

export interface GNode { id: string; w: number; h: number; cluster: string }
export interface GLink { from: string; to: string }
export type Pos = Map<string, { x: number; y: number }>

const hashOf = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0) / 2 ** 32 }

export function graphLayout(nodes: GNode[], links: GLink[], known: Pos = new Map()): Pos {
  const N = nodes.length, out: Pos = new Map()
  if (!N) return out
  const idx = new Map(nodes.map((n, i) => [n.id, i]))
  const x = new Float64Array(N), y = new Float64Array(N), fixed = new Uint8Array(N)
  // clusters (folders) on a loose grid; a new card starts near its cluster, or near a linked card it has
  const clusters = [...new Set(nodes.map(n => n.cluster))].sort()
  const side = Math.ceil(Math.sqrt(clusters.length)), CELL = 1700
  const cpos = new Map(clusters.map((c, i) => [c, { x: (i % side) * CELL, y: Math.floor(i / side) * CELL }]))
  const nbr: number[][] = nodes.map(() => [])
  for (const l of links) {
    const a = idx.get(l.from), b = idx.get(l.to)
    if (a === undefined || b === undefined || a === b) continue
    nbr[a].push(b); nbr[b].push(a)
  }
  nodes.forEach((n, i) => {
    const k = known.get(n.id)
    if (k) { x[i] = k.x + n.w / 2; y[i] = k.y + n.h / 2; fixed[i] = 1; return }
    const c = cpos.get(n.cluster)!, r = hashOf(n.id), a = r * Math.PI * 2, d = 200 + 500 * hashOf(n.id + ".")
    x[i] = c.x + Math.cos(a) * d; y[i] = c.y + Math.sin(a) * d
  })
  for (let i = 0; i < N; i++) {                     // next to a placed neighbour, if any
    if (fixed[i]) continue
    const f = nbr[i].find(j => fixed[j])
    if (f !== undefined) { const a = hashOf(nodes[i].id) * Math.PI * 2; x[i] = x[f] + Math.cos(a) * 800; y[i] = y[f] + Math.sin(a) * 800 }
  }
  const free = [...Array(N).keys()].filter(i => !fixed[i])
  if (free.length) {
    const R = 1400, REST = 720, ITER = Math.min(300, 60 + Math.round(40000 / Math.max(1, N)))
    const ccount = new Map<string, number>(), cx = new Map<string, number>(), cy = new Map<string, number>()
    for (let it = 0; it < ITER; it++) {
      const t = 1 - it / ITER, step = 60 * t + 4
      const fx = new Float64Array(N), fy = new Float64Array(N)
      // repulsion among cards within R (a grid of R-sized cells: only neighbouring cells)
      const grid = new Map<string, number[]>()
      for (let i = 0; i < N; i++) { const k = `${Math.floor(x[i] / R)},${Math.floor(y[i] / R)}`; (grid.get(k) ?? grid.set(k, []).get(k)!).push(i) }
      for (let i = 0; i < N; i++) {
        const gx = Math.floor(x[i] / R), gy = Math.floor(y[i] / R)
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const j of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          if (j <= i) continue
          let ddx = x[i] - x[j], ddy = y[i] - y[j]
          if (!ddx && !ddy) { ddx = hashOf(nodes[i].id) - 0.5; ddy = hashOf(nodes[j].id) - 0.5 }
          const d2 = ddx * ddx + ddy * ddy, d = Math.sqrt(d2)
          if (d > R) continue
          const s = (nodes[i].w + nodes[j].w + nodes[i].h + nodes[j].h) / 4      // their size: bigger cards keep further apart
          const f = (s * s * 0.6) / Math.max(d2, 400)
          fx[i] += ddx / d * f; fy[i] += ddy / d * f; fx[j] -= ddx / d * f; fy[j] -= ddy / d * f
        }
      }
      for (const l of links) {                       // springs
        const a = idx.get(l.from), b = idx.get(l.to)
        if (a === undefined || b === undefined || a === b) continue
        const ddx = x[b] - x[a], ddy = y[b] - y[a], d = Math.hypot(ddx, ddy) || 1, f = (d - REST) * 0.08
        fx[a] += ddx / d * f; fy[a] += ddy / d * f; fx[b] -= ddx / d * f; fy[b] -= ddy / d * f
      }
      ccount.clear(); cx.clear(); cy.clear()        // each folder's cards gather at their middle
      for (let i = 0; i < N; i++) { const c = nodes[i].cluster; ccount.set(c, (ccount.get(c) ?? 0) + 1); cx.set(c, (cx.get(c) ?? 0) + x[i]); cy.set(c, (cy.get(c) ?? 0) + y[i]) }
      for (let i = 0; i < N; i++) {
        const c = nodes[i].cluster, n = ccount.get(c)!
        fx[i] += (cx.get(c)! / n - x[i]) * 0.05; fy[i] += (cy.get(c)! / n - y[i]) * 0.05
      }
      for (const i of free) {
        const m = Math.hypot(fx[i], fy[i])
        if (!m) continue
        const s = Math.min(step, m)
        x[i] += fx[i] / m * s; y[i] += fy[i] / m * s
      }
    }
  }
  // no overlaps: push the free one of each overlapping pair out along the shorter way
  const PAD = 60
  for (let pass = 0; pass < 300; pass++) {
    let moved = false
    const left = (i: number) => x[i] - nodes[i].w / 2
    const order = [...Array(N).keys()].sort((a, b) => left(a) - left(b))       // a sweep along x
    for (let ii = 0; ii < N; ii++) {
      const i = order[ii]
      for (let jj = ii + 1; jj < N; jj++) {
        const j = order[jj]
        if (left(j) >= x[i] + nodes[i].w / 2 + PAD) break
        const ox = (nodes[i].w + nodes[j].w) / 2 + PAD - Math.abs(x[i] - x[j])
        const oy = (nodes[i].h + nodes[j].h) / 2 + PAD - Math.abs(y[i] - y[j])
        if (ox <= 0 || oy <= 0) continue
        if (fixed[i] && fixed[j]) continue
        // the free one moves (both free: each half), out along the shorter way
        const share = fixed[i] ? [0, 1] : fixed[j] ? [1, 0] : [0.5, 0.5]
        if (ox < oy) { const s = x[j] >= x[i] ? 1 : -1; x[i] -= s * ox * share[0]; x[j] += s * ox * share[1] }
        else { const s = y[j] >= y[i] ? 1 : -1; y[i] -= s * oy * share[0]; y[j] += s * oy * share[1] }
        moved = true
      }
    }
    if (!moved) break
  }
  // one still overlapping (hemmed in by cards that stay put): the nearest free spot, outward on a spiral
  const hits = (i: number, cx: number, cy: number) => {
    for (let j = 0; j < N; j++) if (j !== i && Math.abs(cx - x[j]) < (nodes[i].w + nodes[j].w) / 2 + PAD && Math.abs(cy - y[j]) < (nodes[i].h + nodes[j].h) / 2 + PAD) return true
    return false
  }
  for (let i = 0; i < N; i++) {
    if (fixed[i] || !hits(i, x[i], y[i])) continue
    for (let k = 1; k < 4000; k++) {
      const a = k * 0.5, r = 40 * Math.sqrt(k) * 4, cx = x[i] + Math.cos(a) * r, cy = y[i] + Math.sin(a) * r
      if (!hits(i, cx, cy)) { x[i] = cx; y[i] = cy; break }
    }
  }
  nodes.forEach((n, i) => out.set(n.id, { x: Math.round(x[i] - n.w / 2), y: Math.round(y[i] - n.h / 2) }))
  return out
}
