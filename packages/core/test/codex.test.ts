import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, codex, graph, path, turns } from '../src/mod.ts'

const line = (ts: string, type: string, payload: unknown) => JSON.stringify({ timestamp: ts, type, payload }) + '\n'
const t = (s: number) => new Date(Date.UTC(2026, 11, 1, 9, 0, s)).toISOString()

function rollout(): string {
  return line(t(0), 'session_meta', { id: 'sess-1', timestamp: t(0), cwd: '/work/proj', cli_version: '1.0', originator: 'codex_cli' })
    + line(t(1), 'turn_context', { model: 'gpt-5.5', cwd: '/work/proj' })
    + line(t(1), 'response_item', { type: 'message', role: 'developer', id: 'd1', content: [{ type: 'input_text', text: 'be brief' }] })
    + line(t(2), 'response_item', { type: 'message', role: 'user', id: 'u0', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] })
    + line(t(3), 'response_item', { type: 'message', role: 'user', id: 'u1', content: [{ type: 'input_text', text: 'List the files' }] })
    + line(t(4), 'response_item', { type: 'reasoning', id: 'r1', summary: [], encrypted_content: 'x' })
    + line(t(5), 'response_item', { type: 'function_call', id: 'f1', name: 'shell', arguments: '{"cmd":["ls"]}', call_id: 'c1' })
    + line(t(6), 'response_item', { type: 'function_call_output', id: 'o1', call_id: 'c1', output: [{ type: 'input_text', text: 'a.txt\nb.txt' }] })
    + line(t(7), 'response_item', { type: 'message', role: 'assistant', id: 'a1', content: [{ type: 'output_text', text: 'Two files: a.txt, b.txt.' }] })
}

test('codex: a rollout becomes a chain, injected context is not a prompt, re-import adds only new lines', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-codex-'))
  const store = new Store(join(dir, 'store'))
  const file = join(dir, 'rollout-2026-12-01T09-00-00-sess-1.jsonl')
  writeFileSync(file, rollout())
  const r = codex.importCodex(store, file)
  assert.equal(r.tree, 'cx_sess-1')
  assert.equal(r.added, 6)                                    // encrypted-only reasoning is skipped
  const tree = store.load(r.tree)
  assert.equal(tree.meta.cwd, '/work/proj')
  assert.equal(tree.meta.title, 'List the files')
  const leaf = [...tree.nodes.values()].find(n => n.role === 'assistant' && n.kind === 'message')!
  const p = path(tree, leaf.id)
  assert.deepEqual(p.map(n => n.kind), ['message', 'message', 'message', 'tool_call', 'tool_result', 'message'])
  assert.deepEqual(p.map(n => n.role), ['system', 'system', 'user', 'assistant', 'tool', 'assistant'])
  assert.equal(leaf.actor?.model, 'gpt-5.5')
  const call = p[3].content[0] as { t: string; input: unknown }
  assert.deepEqual(call.input, { cmd: ['ls'] })
  assert.equal(turns(tree).filter(x => x.kind === 'prompt').length, 1)

  assert.equal(codex.importCodex(store, file).added, 0)     // idempotent
  appendFileSync(file, line(t(9), 'response_item', { type: 'message', role: 'user', id: 'u2', content: [{ type: 'input_text', text: 'And hidden ones?' }] }))
  const r2 = codex.importCodex(store, file)
  assert.equal(r2.added, 1)
  assert.equal(r2.lines, 1)
})

test('codex: a guardian review hangs off the node it reviewed, marked as a check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-codex-'))
  const store = new Store(join(dir, 'store'))
  const parent = join(dir, 'rollout-2026-12-01T09-00-00-sess-1.jsonl'), child = join(dir, 'rollout-2026-12-01T09-00-05-rev-1.jsonl')
  writeFileSync(parent, rollout())
  writeFileSync(child, line(t(5), 'session_meta', { id: 'rev-1', timestamp: t(5), cwd: '/work/proj', parent_thread_id: 'sess-1', thread_source: 'guardian_review', source: { subagent: { other: 'guardian' } } })
    + line(t(5), 'response_item', { type: 'message', role: 'user', id: 'g1', content: [{ type: 'input_text', text: 'The following is the Codex agent history whose request action you are assessing…' }] })
    + line(t(6), 'response_item', { type: 'message', role: 'assistant', id: 'g2', content: [{ type: 'output_text', text: 'low risk' }] }))
  codex.importCodex(store, parent); codex.importCodex(store, child)
  const g = graph(store.treeIds().map(id => store.load(id)))
  const rev = g.trees.find(x => x.id === 'cx_rev-1')!
  assert.ok(rev.agent && rev.check && rev.spawned_by)
  const root = g.turns.find(x => x.group === 'cx_rev-1' && x.spawn)!
  assert.equal(root.spawn, 'agent')
  assert.equal(g.turns.find(x => x.id === root.parent)!.group, 'cx_sess-1')
})
