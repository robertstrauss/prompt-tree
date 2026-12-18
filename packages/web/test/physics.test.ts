import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GraphSim } from '../src/physics.ts'

// 12 chats on their own, and two chats with their forks
const nodes = Array.from({ length: 18 }, (_, i) => ({ id: `n${i}`, w: 560, h: 200, cluster: 'dir' }))
const links = [{ from: 'n12', to: 'n13' }, { from: 'n12', to: 'n14' }, { from: 'n15', to: 'n16' }, { from: 'n15', to: 'n17' }]
const start = new Map(nodes.map((n, i) => [n.id, { x: (i % 6) * 700, y: Math.floor(i / 6) * 500 }]))
const centre = (p: Map<string, { x: number; y: number }>, ids: string[]) => ({ x: ids.reduce((s, i) => s + p.get(i)!.x, 0) / ids.length, y: ids.reduce((s, i) => s + p.get(i)!.y, 0) / ids.length })
const spread = (p: Map<string, { x: number; y: number }>, ids: string[]) => { const c = centre(p, ids); return Math.max(...ids.map(i => Math.hypot(p.get(i)!.x - c.x, p.get(i)!.y - c.y))) }
const settle = (s: GraphSim) => { let k = 0; while (s.tick() && k < 5000) k++; return k }

test('graph physics: settles; each chat with its forks is a tight cluster, apart from the one of single chats', () => {
  const s = new GraphSim(nodes, links, start, new Set())
  s.reheat(1)
  assert.ok(settle(s) < 5000)
  const p = s.positions()
  const singles = nodes.slice(0, 12).map(n => n.id), a = ['n12', 'n13', 'n14'], b = ['n15', 'n16', 'n17']
  assert.ok(spread(p, a) < 900 && spread(p, b) < 900, `forks near their chat: ${spread(p, a)}, ${spread(p, b)}`)
  const cs = centre(p, singles)
  for (const g of [a, b]) { const c = centre(p, g); assert.ok(Math.hypot(c.x - cs.x, c.y - cs.y) > spread(p, singles), 'a linked group sits outside the singles') }
  for (const i of nodes) for (const j of nodes) {                   // no two overlap
    if (i.id >= j.id) continue
    const P = p.get(i.id)!, Q = p.get(j.id)!
    assert.ok(Math.abs(P.x - Q.x) >= 560 + 39 || Math.abs(P.y - Q.y) >= 200 + 39, `${i.id} and ${j.id} overlap`)
  }
})

test('graph physics: a dragged card pulls its links along and stays where it is dropped', () => {
  const s = new GraphSim(nodes, links, start, new Set())
  s.reheat(1); settle(s)
  const before = s.positions()
  s.hold('n12'); const at = { x: before.get('n12')!.x + 3000, y: before.get('n12')!.y + 2000 }
  for (let k = 0; k < 200; k++) { s.moveHeld(at.x, at.y); s.tick() }
  s.drop(); settle(s)
  const after = s.positions()
  assert.deepEqual(after.get('n12'), at)
  assert.deepEqual(s.pins(), ['n12'])
  const moved = (id: string) => Math.hypot(after.get(id)!.x - before.get(id)!.x, after.get(id)!.y - before.get(id)!.y)
  assert.ok(moved('n13') > 1500 && moved('n14') > 1500, 'its forks came along')
  assert.ok(moved('n0') < moved('n13'), 'an unlinked chat moved less')
})
