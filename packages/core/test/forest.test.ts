import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, claudeCode, graph, layout, mainLine } from '../src/mod.ts'

const L = (sid: string, o: object) => JSON.stringify({ sessionId: sid, cwd: '/p', entrypoint: 'cli', ...o })
const user = (sid: string, uuid: string, parent: string | null, ts: string, text: string, extra: object = {}) =>
  L(sid, { type: 'user', uuid, parentUuid: parent, timestamp: ts, message: { role: 'user', content: text }, ...extra })
const asst = (sid: string, uuid: string, parent: string, ts: string, content: object[]) =>
  L(sid, { type: 'assistant', uuid, parentUuid: parent, timestamp: ts, message: { id: 'm' + uuid, role: 'assistant', model: 'claude-opus-5-5', content } })
const write = (f: string, lines: string[]) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, lines.map(l => l + '\n').join('')) }

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'pt-forest-'))
  const proj = join(dir, 'projects', '-p')
  const orig = [
    user('S1', 'a', null, '2026-12-01T10:00:00Z', 'start'),
    asst('S1', 'b', 'a', '2026-12-01T10:00:05Z', [{ type: 'text', text: 'ok' }]),
    user('S1', 'c', 'b', '2026-12-01T10:01:00Z', 'go on in the original'),
  ]
  write(join(proj, 'S1.jsonl'), orig)
  // a fork: copies a and b (sessionId S1 kept), then continues as S2
  write(join(proj, 'S2.jsonl'), [orig[0], orig[1], user('S2', 'f', 'b', '2026-12-01T11:00:00Z', 'fork goes elsewhere')])
  // the same file under a second project folder (a moved project)
  write(join(dir, 'projects', '-moved', 'S1.jsonl'), orig)
  // a subagent of S1, started by an Agent call in S1
  const call = asst('S1', 'd', 'c', '2026-12-01T10:02:00Z', [{ type: 'tool_use', id: 'T1', name: 'Agent', input: { prompt: 'look it up' } }])
  const res = user('S1', 'e', 'd', '2026-12-01T10:03:00Z', '', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'T1', content: 'found' }] }, toolUseResult: { agentId: 'x1' } })
  write(join(proj, 'S1.jsonl'), [...orig, call, res])
  write(join(proj, 'S1', 'subagents', 'agent-x1.jsonl'), [user('S1', 's1', null, '2026-12-01T10:02:01Z', 'look it up', { agentId: 'x1' })])
  // a headless run started by a shell command in S1 that contains its prompt
  const bash = asst('S1', 'g', 'e', '2026-12-01T10:05:00Z', [{ type: 'tool_use', id: 'T2', name: 'Bash', input: { command: 'claude -p "Reply with exactly: pong"' } }])
  const bres = user('S1', 'h', 'g', '2026-12-01T10:05:09Z', '', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'T2', content: 'pong' }] } })
  write(join(proj, 'S1.jsonl'), [...orig, call, res, bash, bres])
  write(join(dir, 'projects', '-tmp', 'P1.jsonl'), [L('P1', { type: 'user', uuid: 'p1', parentUuid: null, timestamp: '2026-12-01T10:05:03Z', entrypoint: 'sdk-cli', message: { role: 'user', content: 'Reply with exactly: pong' } })])

  const store = new Store(join(dir, 'store'))
  for (const f of claudeCode.sessionFiles(join(dir, 'projects'))) claudeCode.importClaudeCode(store, f)
  return graph(store.treeIds().map(id => store.load(id)))
}

test('a fork and a moved copy merge into the original; the fork is a branch where it diverged', () => {
  const g = setup()
  const main = g.trees.find(t => t.merged.length === 2)!
  assert.ok(main.id.startsWith('cc_S1~'))                        // the original is primary, not the fork
  const turns = g.turns.filter(t => t.group === main.id)
  assert.equal(new Set(turns.map(t => t.first)).size, turns.length) // no duplicate cards
  const start = turns.find(t => t.title === 'start')!
  const kids = turns.filter(t => t.parent === start.id).map(t => t.title).sort()
  assert.deepEqual(kids, ['fork goes elsewhere', 'go on in the original'])
})

test('a subagent and a headless run hang off the turns that started them', () => {
  const g = setup()
  const byId = new Map(g.turns.map(t => [t.id, t]))
  const sub = g.turns.find(t => t.title === 'look it up' && t.spawn)!
  assert.equal(sub.spawn, 'agent')
  assert.equal(byId.get(sub.parent!)!.title, 'go on in the original')
  const run = g.turns.find(t => t.title === 'Reply with exactly: pong')!
  assert.equal(run.spawn, 'cli')
  assert.equal(byId.get(run.parent!)!.group, sub.group === run.group ? '' : byId.get(sub.parent!)!.group)
  // the layout: spawned sessions are side branches with dashed wires, and only one column remains
  const L = layout(g.turns)
  assert.equal(L.columns.length, 1)
  assert.equal(L.wires.filter(w => w.spawn).length, 2)
  assert.ok(L.placed.get(sub.id)!.lane > 0)
})

test('a compaction whose kept segment ends in a line written after it is not its own ancestor', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-loop-')), f = join(dir, 'projects', '-p', 'L1.jsonl')
  write(f, [
    user('L1', 'a', null, '2026-12-01T10:00:00Z', 'before'),
    asst('L1', 'b', 'a', '2026-12-01T10:00:05Z', [{ type: 'text', text: 'ok' }]),
    // its logical parent was never written; the tail of what it kept is written after it, from it
    L('L1', { type: 'system', subtype: 'compact_boundary', uuid: 'k', parentUuid: null, logicalParentUuid: 'never', timestamp: '2026-12-01T10:01:00Z', content: 'Conversation compacted',
      compactMetadata: { preservedSegment: { tailUuid: 't' }, preservedMessages: { uuids: ['t'] } } }),
    user('L1', 's', 'k', '2026-12-01T10:01:01Z', 'summary', { isCompactSummary: true }),
    asst('L1', 't', 's', '2026-12-01T10:01:02Z', [{ type: 'text', text: 'kept' }]),
    user('L1', 'u', 't', '2026-12-01T10:02:00Z', 'after'),
  ])
  const store = new Store(join(dir, 'store'))
  const { tree } = claudeCode.importClaudeCode(store, f)
  const at = () => { const t = store.load(tree); return (a: string) => [...t.nodes.values()].find(n => n.source?.anchor === a)! }
  assert.deepEqual(at()('k').parents, [at()('b').id])
  // one stored in a loop by an older import is linked again
  store.append(tree, [{ e: 'meta', id: at()('k').id, ts: new Date().toISOString(), set: { parents: [at()('t').id] } }])
  assert.equal(claudeCode.repairCompactions(store).length, 1)
  assert.deepEqual(at()('k').parents, [at()('b').id])
  assert.equal(claudeCode.repairCompactions(store).length, 0)
  const g = graph([store.load(tree)])
  assert.equal(mainLine(g.turns).end(g.trees[0].id)!.title, 'after')
})

test('a deleted fork is left out with all below it, until something is written in it again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-gone-')), f = join(dir, 'projects', '-p', 'G1.jsonl')
  const lines = [
    user('G1', 'a', null, '2026-12-01T10:00:00Z', 'start'),
    user('G1', 'b', 'a', '2026-12-01T10:01:00Z', 'main'),
    user('G1', 'x', 'a', '2026-12-01T10:02:00Z', 'fork'),
    user('G1', 'y', 'x', '2026-12-01T10:03:00Z', 'fork goes on'),
  ]
  write(f, lines)
  const store = new Store(join(dir, 'store'))
  const { tree } = claudeCode.importClaudeCode(store, f)
  const titles = () => graph([store.load(tree)]).turns.map(t => t.title)
  const x = graph([store.load(tree)]).turns.find(t => t.title === 'fork')!
  store.append(tree, [{ e: 'meta', id: tree, ts: '2026-12-01T11:00:00Z', set: { [`gone:${x.first}`]: '2026-12-01T11:00:00Z' } }])
  assert.deepEqual(titles(), ['start', 'main'])
  assert.equal(graph([store.load(tree)]).turnAt(tree, x.first), undefined)
  write(f, [...lines, user('G1', 'z', 'y', '2026-12-01T12:00:00Z', 'written since')])
  claudeCode.importClaudeCode(store, f)
  assert.deepEqual(titles(), ['start', 'main', 'fork', 'fork goes on', 'written since'])
})
