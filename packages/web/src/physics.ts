// Graph mode's physics (settings: "Graph physics"): linked cards pull together on springs, all cards
// push apart (and never overlap), each group of linked cards is a cluster, and the chats with no links
// at all (most have none: links are mostly a chat and its forks) gather in one cluster of their own.
// Clusters push each other apart as wholes, so they don't mix.
// A card dragged by its title is held under the pointer and pulls its neighbours along; dropped, it
// stays where it was put (pinned) and the rest settles around it. A double click on its grip lets go.

import type { GNode, GLink, Pos } from './graphlayout.ts'

const REST = 480               // a spring's length (centre to centre)
const SPRING = 0.5
const CHARGE = 3000            // repulsion: CHARGE / distance, for cards of the usual size
const RANGE = 1600             // ... within this distance
const GATHER = 0.03            // towards its cluster's middle
const APART = 240              // the least gap between two clusters' discs
const GRAVITY = 0.004          // towards the middle of everything (clusters don't drift apart)
const DECAY = 0.6              // velocity kept from tick to tick
const PAD = 40                 // the least gap between two cards
const SINGLES = '\u0000singles'

export class GraphSim {
  readonly ids: string[]
  private idx: Map<string, number>
  private x: Float64Array; private y: Float64Array
  private vx: Float64Array; private vy: Float64Array
  private w: Float64Array; private h: Float64Array
  private cl: Int32Array; private ncl: number
  private links: [number, number, number][] = []      // a, b, a's share of the pull
  readonly pinned: Uint8Array
  private held = -1
  alpha = 0

  /** `start`: each card's top left; `pins`: cards put in place by hand. */
  constructor(nodes: GNode[], links: GLink[], start: Pos, pins: Set<string>) {
    const N = nodes.length
    this.ids = nodes.map(n => n.id)
    this.idx = new Map(this.ids.map((id, i) => [id, i]))
    this.x = new Float64Array(N); this.y = new Float64Array(N); this.vx = new Float64Array(N); this.vy = new Float64Array(N)
    this.w = new Float64Array(nodes.map(n => n.w)); this.h = new Float64Array(nodes.map(n => n.h))
    this.pinned = new Uint8Array(N)
    const deg = new Float64Array(N), seen = new Set<string>()
    for (const l of links) {
      const a = this.idx.get(l.from), b = this.idx.get(l.to)
      if (a === undefined || b === undefined || a === b) continue
      const k = a < b ? `${a},${b}` : `${b},${a}`
      if (seen.has(k)) continue
      seen.add(k); this.links.push([a, b, 0]); deg[a]++; deg[b]++
    }
    for (const l of this.links) l[2] = deg[l[1]] / (deg[l[0]] + deg[l[1]])   // the less linked one moves more
    // clusters: each group of linked cards, and one of all the unlinked ones
    const up = [...Array(N).keys()], find = (i: number): number => (up[i] === i ? i : (up[i] = find(up[i])))
    for (const [a, b] of this.links) up[find(a)] = find(b)
    const names = nodes.map((_, i) => (deg[i] ? `c${find(i)}` : SINGLES)), cls = [...new Set(names)]
    this.cl = new Int32Array(names.map(c => cls.indexOf(c))); this.ncl = cls.length
    nodes.forEach((n, i) => {
      const p = start.get(n.id) ?? { x: 0, y: 0 }
      this.x[i] = p.x + n.w / 2; this.y[i] = p.y + n.h / 2
      if (pins.has(n.id)) this.pinned[i] = 1
    })
  }

  has(id: string) { return this.idx.has(id) }
  reheat(a: number) { this.alpha = Math.max(this.alpha, a) }

  /** Picked up by its title: held where the pointer puts its top left. */
  hold(id: string) { const i = this.idx.get(id); if (i !== undefined) { this.held = i; this.reheat(0.3) } }
  moveHeld(left: number, top: number) {
    const i = this.held
    if (i < 0) return
    this.x[i] = left + this.w[i] / 2; this.y[i] = top + this.h[i] / 2; this.vx[i] = this.vy[i] = 0
    this.reheat(0.3)
  }
  /** Dropped: it stays there. */
  drop() { if (this.held >= 0) { this.pinned[this.held] = 1; this.held = -1 } }
  unpin(id: string) { const i = this.idx.get(id); if (i !== undefined) { this.pinned[i] = 0; this.reheat(0.3) } }
  pins(): string[] { return this.ids.filter((_, i) => this.pinned[i]) }

  /** One step; false once it has settled. */
  tick(): boolean {
    const N = this.ids.length, a = this.alpha
    if (!N || a < 0.002) { this.alpha = 0; return false }
    const { x, y, vx, vy, w, h } = this
    const fixed = (i: number) => i === this.held || !!this.pinned[i]
    for (const [i, j, bi] of this.links) {                            // springs
      const dx = x[j] - x[i], dy = y[j] - y[i], d = Math.hypot(dx, dy) || 1
      const f = (d - REST) / d * SPRING * a
      vx[j] -= dx * f * bi; vy[j] -= dy * f * bi
      vx[i] += dx * f * (1 - bi); vy[i] += dy * f * (1 - bi)
    }
    const grid = new Map<string, number[]>()                         // repulsion: only cards in nearby cells
    for (let i = 0; i < N; i++) { const k = `${Math.floor(x[i] / RANGE)},${Math.floor(y[i] / RANGE)}`; (grid.get(k) ?? grid.set(k, []).get(k)!).push(i) }
    for (let i = 0; i < N; i++) {
      const gx = Math.floor(x[i] / RANGE), gy = Math.floor(y[i] / RANGE)
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (const j of grid.get(`${gx + ox},${gy + oy}`) ?? []) {
        if (j <= i) continue
        let dx = x[i] - x[j], dy = y[i] - y[j]
        if (!dx && !dy) { dx = (i % 7) - 3 + 0.5; dy = (j % 5) - 2 + 0.5 }
        const d = Math.hypot(dx, dy)
        if (d > RANGE) continue
        const size = (w[i] + h[i] + w[j] + h[j]) / 1600               // (1 for two cards of the usual size)
        const f = CHARGE * size * a / Math.max(d, 60) / d
        vx[i] += dx * f; vy[i] += dy * f; vx[j] -= dx * f; vy[j] -= dy * f
      }
    }
    const cx = new Float64Array(this.ncl), cy = new Float64Array(this.ncl), cn = new Float64Array(this.ncl)
    let mx = 0, my = 0
    for (let i = 0; i < N; i++) { cx[this.cl[i]] += x[i]; cy[this.cl[i]] += y[i]; cn[this.cl[i]]++; mx += x[i]; my += y[i] }
    mx /= N; my /= N
    // clusters apart: two whose discs (of about their cards' area) overlap push away from each other
    const area = new Float64Array(this.ncl)
    for (let i = 0; i < N; i++) area[this.cl[i]] += (w[i] + PAD) * (h[i] + PAD * 4)
    const rad = Array.from(area, A => Math.sqrt(A / Math.PI) * 1.2)
    const px = new Float64Array(this.ncl), py = new Float64Array(this.ncl)
    for (let c = 0; c < this.ncl; c++) for (let e = c + 1; e < this.ncl; e++) {
      let dx = cx[c] / cn[c] - cx[e] / cn[e], dy = cy[c] / cn[c] - cy[e] / cn[e]
      if (!dx && !dy) { dx = c - e; dy = 1 }
      const d = Math.hypot(dx, dy), need = rad[c] + rad[e] + APART
      if (d >= need) continue
      const f = (need - d) / d * 0.08 * a, sc = cn[e] / (cn[c] + cn[e])
      px[c] += dx * f * sc; py[c] += dy * f * sc; px[e] -= dx * f * (1 - sc); py[e] -= dy * f * (1 - sc)
    }
    for (let i = 0; i < N; i++) { vx[i] += px[this.cl[i]]; vy[i] += py[this.cl[i]] }
    for (let i = 0; i < N; i++) {
      const c = this.cl[i]
      vx[i] += ((cx[c] / cn[c] - x[i]) * GATHER + (mx - x[i]) * GRAVITY) * a
      vy[i] += ((cy[c] / cn[c] - y[i]) * GATHER + (my - y[i]) * GRAVITY) * a
    }
    for (let i = 0; i < N; i++) {
      if (fixed(i)) { vx[i] = vy[i] = 0; continue }
      vx[i] *= DECAY; vy[i] *= DECAY
      const s = Math.hypot(vx[i], vy[i])
      if (s > 120) { vx[i] *= 120 / s; vy[i] *= 120 / s }
      x[i] += vx[i]; y[i] += vy[i]
    }
    this.separate(fixed)
    this.alpha += (0 - this.alpha) * 0.0228
    return true
  }

  /** No two cards overlap: the free one of each overlapping pair moves out the shorter way. */
  private separate(fixed: (i: number) => boolean) {
    const N = this.ids.length, { x, y, w, h } = this
    const order = [...Array(N).keys()].sort((a, b) => (x[a] - w[a] / 2) - (x[b] - w[b] / 2))
    for (let ii = 0; ii < N; ii++) {
      const i = order[ii]
      for (let jj = ii + 1; jj < N; jj++) {
        const j = order[jj]
        if (x[j] - w[j] / 2 >= x[i] + w[i] / 2 + PAD) break
        const ox = (w[i] + w[j]) / 2 + PAD - Math.abs(x[i] - x[j]), oy = (h[i] + h[j]) / 2 + PAD - Math.abs(y[i] - y[j])
        if (ox <= 0 || oy <= 0) continue
        const fi = fixed(i), fj = fixed(j)
        if (fi && fj) continue
        const [si, sj] = fi ? [0, 1] : fj ? [1, 0] : [0.5, 0.5]
        if (ox < oy) { const s = x[j] >= x[i] ? 1 : -1; x[i] -= s * ox * si * 0.5; x[j] += s * ox * sj * 0.5 }
        else { const s = y[j] >= y[i] ? 1 : -1; y[i] -= s * oy * si * 0.5; y[j] += s * oy * sj * 0.5 }
      }
    }
  }

  /** Each card's top left. */
  positions(): Pos {
    const out: Pos = new Map()
    this.ids.forEach((id, i) => out.set(id, { x: Math.round(this.x[i] - this.w[i] / 2), y: Math.round(this.y[i] - this.h[i] / 2) }))
    return out
  }
}
