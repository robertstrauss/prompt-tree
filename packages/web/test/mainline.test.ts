// The canvas, the lists and the title agree on a chat's main line, whatever is folded or hidden.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { layout, mainLine, type GraphTree, type GraphTurn } from '../../core/src/mod.ts'
import { prepare } from '../src/prepare.ts'
import { DEFAULTS } from '../src/settings.ts'
import { forkForest } from '../src/forks.ts'

let clock = 0
const T = (id: string, parent: string | null, o: Partial<GraphTurn> = {}): GraphTurn => {
  const ts = new Date(Date.UTC(2026, 0, 1) + ++clock * 60_000).toISOString()
  return { id, parent, group: 'g', tree: 'g', ts, last_ts: ts, first: id, last: id, nodes: 1, title: id, preview: '', role: 'user', models: [], images: [], visuals: [], tools: 0, kind: 'prompt', ...o }
}
const tree: GraphTree = { id: 'g', title: 'chat', merged: [] }
const draw = (turns: GraphTurn[]) => {
  const items = prepare(turns, [tree], DEFAULTS, new Set(), null)
  const L = layout(items, { twigs: true })
  const lane0 = items.filter(t => L.placed.get(t.id)!.lane === 0 && !L.placed.get(t.id)!.twig).sort((a, b) => L.placed.get(a.id)!.y - L.placed.get(b.id)!.y)
  return { items, L, last: lane0.at(-1)!.id, byId: new Map(items.map(t => [t.id, t])) }
}

// main: a b c [C1 compacts] d; a fork at a: f1 f2 f3 [C2 compacts, later than C1] f4
const chat = () => [T('a', null), T('b', 'a'), T('c', 'b'), T('f1', 'a'), T('f2', 'f1'), T('c2', 'c'), T('c3', 'c2'), T('C1', 'c3', { kind: 'compact' }), T('d', 'C1'),
  T('C2', 'f2', { kind: 'compact' }), T('f4', 'C2')]

test('a fork compacted later stays beside the main line, in one column, and the title opens the last card under it', () => {
  const turns = chat(), { L, last, byId } = draw(turns)
  assert.equal(mainLine(turns).end('g')!.id, 'd')
  assert.equal(last, 'd')
  assert.equal(L.columns.length, 1)                          // not a second column of the same title
  assert.equal(byId.get('C1')!.parent, null)
  assert.equal(byId.get('C1')!.fold, 'folded')
  assert.equal(byId.get('C2')!.parent, 'C1')                 // a, where the fork left, is folded into C1
  assert.equal(byId.get('C2')!.fold, 'folded')
  assert.ok(L.placed.get('f4')!.lane > 0)
})

test('folding does not make a longer fork the main line', () => {
  // after folding, the main line shows 2 cards and the fork 4: it is still the fork
  const turns = [T('a', null), T('b', 'a'), T('x1', 'a'), T('c', 'b'), T('d', 'c'), T('e', 'd'), T('C', 'e', { kind: 'compact' }), T('z', 'C'), T('x2', 'x1'), T('x3', 'x2'), T('x4', 'x3')]
  const { last, L } = draw(turns)
  assert.equal(last, 'z')
  assert.ok(L.placed.get('x4')!.lane > 0)
})

test('the lists name the same main line and forks', () => {
  const turns = chat(), f = forkForest([tree], turns)
  assert.equal(f.roots.length, 1)
  assert.equal(f.roots[0].latest!.id, 'd')
  assert.deepEqual(f.roots[0].kids.map(k => [k.id, k.latest!.id]), [['f1', 'f4']])
})

test('side notes, other agents\' sessions and hidden events do not take the main line', () => {
  const turns = [T('a', null), T('n', 'a', { sticky: { quote: 'q' } }), T('s', 'a', { spawn: 'agent' }), T('ev', 'a', { auto: true }), T('b', 'ev'), T('c', 'b'), T('y', 'a')]
  assert.deepEqual([...mainLine(turns).main].sort(), ['b', 'c', 'ev'])
  const { last, byId } = draw(turns)
  assert.equal(byId.get('b')!.main, true)                    // carried over the hidden event
  assert.equal(last, 'c')
})

test("another agent in a chat is listed under it, without being a fork; the chat stays one line", () => {
  const turns = [T("a", null, { agent: "claude-code" }), T("b", "a", { agent: "ollama/qwen3", title: "ask qwen" }), T("c", "b", { agent: "ollama/qwen3" }), T("d", "c", { agent: "claude-code" }), T("f", "a", { agent: "claude-code" })]
  const { roots } = forkForest([tree], turns)
  const kids = roots[0].kids
  assert.deepEqual(kids.map(k => [!!k.section, k.title]).sort(), [[false, "f"], [true, "qwen3: ask qwen"]])
  const s = kids.find(k => k.section)!
  assert.equal(s.latest!.id, "c"); assert.equal(s.t.family, "qwen")
  assert.equal(roots[0].latest!.id, "d")
})
