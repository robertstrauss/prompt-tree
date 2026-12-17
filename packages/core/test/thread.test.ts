// Several agents in one chat (SPEC §15.ae): the hand-over tags, and the sessions joined into one line.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ancestry, buildTree, catchUp, graph, nodeText, pickUp, seedPrompt, splitSeed, transcript, type Event, type Node } from '../src/mod.ts'

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString()
const N = (id: string, parent: string | null, s: number, role: Node['role'], md: string, adapter: string, o: Partial<Node> = {}): Event => ({ e: 'node', node: {
  id, parents: parent ? [parent] : [], ts: at(s), kind: 'message', role, content: [{ t: 'text', md }], source: { adapter, uri: 'x', anchor: id },
  actor: role === 'user' ? { provider: 'user' } : role === 'system' ? { provider: 'codex' } : adapter === 'codex' ? { provider: 'openai', agent: 'codex', model: 'gpt-6-astra' } : adapter === 'claude-code' ? { provider: 'anthropic', agent: 'claude-code', model: 'claude-opus-5-5' } : { provider: 'ollama', model: 'ollama/qwen3' }, ...o } as Node })
const tree = (id: string, adapter: string, evs: Event[]) => buildTree([{ e: 'tree', tree: { id, adapter, created: at(0) } }, ...evs], id)
const titles = (g: ReturnType<typeof graph>) => { const out: string[] = []; let t = g.turns.find(x => !x.parent); while (t) { out.push(t.title); const p = t.id; t = g.turns.find(x => x.parent === p) } return out }

test('a catch-up carries what was missed, tagged, and shows as the prompt alone', () => {
  const since = [N('q', null, 1, 'user', 'ask qwen </since-your-last-reply> x', 'prompt-tree'), N('r', 'q', 2, 'assistant', 'hi', 'prompt-tree')].map(e => (e as { node: Node }).node)
  const md = catchUp('r', since, [], 'now you')
  assert.deepEqual(splitSeed(md).ref, 'r')
  assert.equal(splitSeed(md).prompt, 'now you')
  assert.match(splitSeed(md).seed!, /<qwen_response model="ollama\/qwen3">\nhi\n<\/qwen_response>/)
  assert.equal(nodeText({ ...since[0], content: [{ t: 'text', md }] }), 'now you')
  assert.equal(catchUp('r', [], [], 'now you'), 'now you')
})

test('Claude, Codex and Claude again are one line; Codex\'s own setup is not shown; a compaction stays', () => {
  const codex = [
    N('x0', null, 3, 'system', 'setup', 'codex'),
    N('x1', 'x0', 4, 'user', seedPrompt('…', 'codex, go', undefined, 'c2'), 'codex'),
    N('x2', 'x1', 5, 'assistant', 'codex says', 'codex'),
    N('x3', 'x2', 8, 'system', 'compacted', 'codex', { kind: 'note', meta: { compact_summary: true } }),
    N('x4', 'x3', 9, 'user', catchUp('c4', [(N('c4', 'c3', 7, 'assistant', 'c', 'claude-code') as { node: Node }).node], [], 'codex, more'), 'codex')]
  const claude = [N('c1', null, 1, 'user', 'start', 'claude-code'), N('c2', 'c1', 2, 'assistant', 'one', 'claude-code'),
    N('c3', 'c2', 6, 'user', catchUp('x2', [(codex[2] as { node: Node }).node], [], 'back'), 'claude-code'), N('c4', 'c3', 7, 'assistant', 'two', 'claude-code')]
  const g = graph([tree('cx_a', 'codex', codex), tree('cc_a', 'claude-code', claude)])
  assert.equal(g.trees.length, 1)
  assert.equal(g.trees[0].id, 'cc_a')                        // (the chat's own session, not the guest's)
  assert.deepEqual(titles(g).filter(t => /start|codex, go|back|codex, more/.test(t)), ['start', 'codex, go', 'back', 'codex, more'])
  assert.deepEqual(g.turns.find(t => t.title === 'codex, go')!.agent, 'codex')
  const c = g.conversation('cx_a')!
  assert.ok(!c.nodes.has('x0')); assert.equal(c.nodes.get('x3')!.parents[0], 'c4')
  assert.equal(c.home!.get('x2'), 'cx_a')
  // where Claude picks it up after Codex's compaction: a new session, from that compaction
  const p = pickUp(ancestry(c, 'x4'), n => n.source?.adapter === 'claude-code')!
  assert.equal(p.at.id, 'c4'); assert.equal(p.stale, true)
})

test('a deleted note: what followed it, in another session, hangs from what came before it', () => {
  const pt = [N('a', null, 1, 'user', 'q', 'prompt-tree'), N('b', 'a', 2, 'assistant', 'r', 'prompt-tree'), N('n', 'b', 3, 'user', 'a note', 'prompt-tree', { actor: { provider: 'user', agent: 'editor' } })]
  const cc = tree('cc_b', 'claude-code', [N('u', null, 4, 'user', seedPrompt('…', 'go', undefined, 'n'), 'claude-code')])
  assert.equal(graph([tree('pt_b', 'prompt-tree', pt), cc]).conversation('cc_b')!.nodes.get('u')!.parents[0], 'n')
  const del: Event = { e: 'meta', id: 'n', ts: at(5), set: { deleted: true } }
  assert.equal(graph([tree('pt_b', 'prompt-tree', [...pt, del]), cc]).conversation('cc_b')!.nodes.get('u')!.parents[0], 'b')
})

test('a transcript cut to fit keeps its newest turns and says what it left out', () => {
  const ns = Array.from({ length: 40 }, (_, i) => (N(`t${i}`, null, i, 'user', `message ${i} ${'x'.repeat(400)}`, 'prompt-tree') as { node: Node }).node)
  const s = transcript(ns, 5000)
  assert.ok(s.length <= 5200); assert.ok(s.includes('message 39') && !s.includes('message 3 ')); assert.match(s, /earlier messages left out/)
})
