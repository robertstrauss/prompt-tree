import { test } from 'node:test'
import assert from 'node:assert/strict'
import { graphLayout } from '../src/graphlayout.ts'

const nodes = Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, w: 560, h: 120 + (i % 5) * 150, cluster: `dir${i % 4}` }))
const links = Array.from({ length: 30 }, (_, i) => ({ from: `n${i}`, to: `n${(i * 7 + 3) % 40}` }))
const overlaps = (pos: Map<string, { x: number; y: number }>) => {
  let n = 0
  for (const a of nodes) for (const b of nodes) {
    if (a.id >= b.id) continue
    const p = pos.get(a.id)!, q = pos.get(b.id)!
    if (p.x < q.x + b.w && q.x < p.x + a.w && p.y < q.y + b.h && q.y < p.y + a.h) n++
  }
  return n
}

test('graph layout: no two cards overlap, and the same input gives the same places', () => {
  const a = graphLayout(nodes, links), b = graphLayout(nodes, links)
  assert.equal(overlaps(a), 0)
  assert.deepEqual([...a], [...b])
})

test('graph layout: cards placed before keep their places; new ones fit around them', () => {
  const first = graphLayout(nodes.slice(0, 30), links)
  const all = graphLayout(nodes, links, first)
  for (const [id, p] of first) assert.deepEqual(all.get(id), p)
  assert.equal(overlaps(all), 0)
})
