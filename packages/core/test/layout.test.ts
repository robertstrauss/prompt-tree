import { test } from 'node:test'
import assert from 'node:assert/strict'
import { layout, type LayoutItem } from '../src/layout.ts'

let n = 0
const T = (id: string, parent: string | null): LayoutItem => ({ id, parent, ts: `2026-12-01T10:${String(n++).padStart(2, '0')}:00Z` })
const pos = (l: ReturnType<typeof layout>, id: string) => { const p = l.placed.get(id)!; return [p.lane, p.row] }

test('a chain runs straight down one lane', () => {
  const l = layout([T('a', null), T('b', 'a'), T('c', 'b')])
  assert.deepEqual(['a', 'b', 'c'].map(id => pos(l, id)), [[0, 0], [0, 1], [0, 2]])
  assert.equal(l.columns[0].lanes, 1)
})

test('later children branch right, one row below their parent; lanes are reused', () => {
  // a ─ b ─ c ─ d ─ e ─ f
  //  ╲      ╲                 x (child of a) ends early; y (child of c) can reuse lane 1 below it
  //   x      y ─ z
  const l = layout([T('a', null), T('b', 'a'), T('x', 'a'), T('c', 'b'), T('d', 'c'), T('y', 'c'), T('z', 'y'), T('e', 'd'), T('f', 'e')])
  assert.deepEqual(pos(l, 'x'), [1, 1])
  assert.deepEqual(pos(l, 'y'), [1, 3])        // row = depth; lane 1 is free again after row 1
  assert.deepEqual(pos(l, 'z'), [1, 4])
  assert.equal(l.columns[0].lanes, 2)
  assert.ok(l.wires.some(w => w.from === 'c' && w.to === 'y' && w.branch))
  assert.ok(l.wires.some(w => w.from === 'b' && w.to === 'c' && !w.branch))
})

test('overlapping branches get separate lanes, nested branches go further right', () => {
  const l = layout([T('a', null), T('b', 'a'), T('p', 'a'), T('c', 'b'), T('q', 'p'), T('q2', 'p'), T('r', 'b')])
  assert.equal(pos(l, 'p')[0], 1)
  assert.equal(pos(l, 'r')[0], 2)             // p's lane is busy at rows 0–2
  assert.equal(pos(l, 'q2')[0], 3)            // right of its parent branch (p, lane 1), lane 2 busy
})

test('columns: one per root, most recent first, pinned first; deterministic', () => {
  const items = [T('old', null), T('old2', 'old'), T('new', null)]
  const l = layout(items)
  assert.deepEqual(l.columns.map(c => c.root), ['new', 'old'])
  assert.deepEqual(layout(items, { pinned: ['old'] }).columns.map(c => c.root), ['old', 'new'])
  assert.deepEqual([...layout([...items].reverse()).placed.values()].sort((a, b) => a.id < b.id ? -1 : 1),
                   [...l.placed.values()].sort((a, b) => a.id < b.id ? -1 : 1))
  assert.ok(l.placed.get('old')!.x > l.placed.get('new')!.x)
})

test('a repeated id cannot make the layout loop', () => {
  const l = layout([T('a', null), T('b', 'a'), { id: 'b', parent: 'a', ts: '2026-12-01T11:00:00Z' }, T('c', 'b')])
  assert.ok(l.placed.size <= 3)
})

test('the longer child keeps the lane, so a dead-end stub branches off instead of the conversation', () => {
  // a ─ err (earliest, dead end)
  //  ╲ b ─ c ─ d   (the real continuation)
  const l = layout([T('a', null), T('err', 'a'), T('b', 'a'), T('c', 'b'), T('d', 'c')])
  assert.deepEqual(pos(l, 'b'), [0, 1])
  assert.deepEqual(pos(l, 'err'), [1, 1])
  assert.equal(l.columns[0].lanes, 2)
})

test('twigs: single-turn side branches stack under their parent, indented, pushing the line down', () => {
  // a ─ b ─ c, with x and y (leaves) off a, and p ─ q (a real branch) off b
  const l = layout([T('a', null), T('b', 'a'), T('x', 'a'), T('y', 'a'), T('c', 'b'), T('d', 'c'), T('e', 'd'), T('p', 'b'), T('q', 'p')], { twigs: true, indent: 20 })
  assert.deepEqual(['a', 'x', 'y', 'b', 'c'].map(id => pos(l, id)), [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]])
  assert.ok(l.placed.get('x')!.twig && l.placed.get('x')!.x === 20)
  assert.ok(l.wires.some(w => w.from === 'a' && w.to === 'b'))      // the line skips over its twigs
  assert.deepEqual(pos(l, 'p'), [1, 4])
})

test('heights: a row is as tall as its tallest card; timeline rows are shared across columns', () => {
  const l = layout([T('a', null), { ...T('b', 'a'), h: 200 }, T('c', 'b')], { rowH: 50, gap: 10 })
  assert.deepEqual(['a', 'b', 'c'].map(id => l.placed.get(id)!.y), [0, 50, 260])
  const rank: Record<string, number> = { r1: 0, s1: 1, r2: 2, s2: 3 }
  const t = layout([T('r1', null), T('s1', null), T('r2', 'r1'), T('s2', 's1')], { rowH: 50, gap: 10, rowOf: id => rank[id] })
  assert.deepEqual(['r1', 's1', 'r2', 's2'].map(id => t.placed.get(id)!.y), [0, 50, 100, 150])
})

test('timeline: extra rows (commits) open between items and report their tops', () => {
  const rank: Record<string, number> = { a: 0, b: 2 }
  const l = layout([T('a', null), T('b', 'a')], { rowH: 50, gap: 10, rowOf: id => rank[id], minRows: new Map([[1, 20]]) })
  assert.deepEqual(['a', 'b'].map(id => l.placed.get(id)!.y), [0, 80])
  assert.equal(l.rowY!.get(1), 50)
})

test('timeline: an off-screen card shares a row without stretching it; thin items sit close', () => {
  // far (h 200) is off screen and squeezed into row 1 with b
  const rank: Record<string, number> = { a: 0, b: 1, far: 1, c: 2 }
  const items = [T('a', null), T('b', 'a'), T('c', 'b'), { ...T('far', null), h: 200 }]
  const l = layout(items, { rowH: 50, gap: 10, rowOf: id => rank[id], sizes: id => id !== 'far' })
  assert.deepEqual(['a', 'b', 'c'].map(id => l.placed.get(id)!.y), [0, 50, 100])
  const thin = layout([T('a', null), { ...T('b', 'a'), h: 6, gap: 4 }, T('c', 'b')], { rowH: 50, gap: 10 })
  assert.deepEqual(['a', 'b', 'c'].map(id => thin.placed.get(id)!.y), [0, 50, 60])
})

test('branches stack on their own: a tall card in one lane does not push down the next card in another', () => {
  // a → b (tall) → c on the main line; a → x → y a side branch of short cards
  const items = [T('a', null), { ...T('b', 'a'), h: 300 }, T('c', 'b'), T('d', 'c'), T('e', 'd'), T('x', 'a'), T('y', 'x'), T('z', 'y')]
  const l = layout(items, { rowH: 72, gap: 12 })
  const y = (id: string) => l.placed.get(id)!.y
  assert.equal(y('b'), y('x'))                       // both one step below a
  assert.equal(y('c'), y('b') + 300 + 12)            // below the tall card
  assert.equal(y('y'), y('x') + 60 + 12)             // not stretched to the tall card's height
  assert.ok(l.placed.get('x')!.lane > l.placed.get('b')!.lane)
})
