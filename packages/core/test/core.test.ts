import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, Index, claudeCode, chatgpt, path, ancestry, toAnthropic, toOpenAI, transcript, exportTree, exportChatGPT, ulid, ulidTime, turns } from '../src/mod.ts'
import type { Tree } from '../src/mod.ts'
import { claudeCodeLines, chatgptConversations } from './fixtures/make.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'pt-test-'))
const byAnchor = (t: Tree, a: string) => [...t.nodes.values()].find(n => n.source?.anchor?.endsWith(a))!

function ccSetup(lines = claudeCodeLines(), tail = '') {
  const dir = tmp()
  const file = join(dir, 'sess-1.jsonl')
  writeFileSync(file, lines.map(l => l + '\n').join('') + tail)
  const store = new Store(join(dir, 'store'))
  return { dir, file, store, r: claudeCode.importClaudeCode(store, file) }
}

test('ulid: time part is the event time; seeded ids are stable', () => {
  const ts = '2026-12-01T10:00:00.123Z'
  assert.equal(ulidTime(ulid(ts)), Date.parse(ts))
  assert.equal(ulid(ts, 'x'), ulid(ts, 'x'))
  assert.notEqual(ulid(ts, 'x'), ulid(ts, 'y'))
  assert.equal(ulid(ts).length, 26)
})

test('claude code: message lines become nodes, pass-through lines are skipped in the chain', () => {
  const { dir, store, r } = ccSetup()
  const t = store.load(r.tree)
  assert.equal(r.tree, claudeCode.treeIdFor(join(dir, 'sess-1.jsonl')))
  assert.match(r.tree, /^cc_sess-1~[0-9a-f]{6}$/)                      // from the file name
  assert.equal(t.nodes.size, 13)                        // 4 user + 6 assistant lines, a tool result, the compaction boundary and its summary
  assert.deepEqual(byAnchor(t, 'm1').parents, [byAnchor(t, 'u1').id])   // through the attachment
  assert.deepEqual(byAnchor(t, 'm4').parents, [byAnchor(t, 'r1').id])   // through turn_duration
  assert.deepEqual(byAnchor(t, 'c1').parents, [byAnchor(t, 'm6').id])   // compaction keeps its logical parent
  assert.equal(t.roots.length, 1)
  assert.equal((t.meta.title), 'Plot trig functions')
  assert.equal(byAnchor(t, 'm3').kind, 'tool_call')
  assert.equal(byAnchor(t, 'r1').kind, 'tool_result')
  assert.equal(byAnchor(t, 'm6').actor?.model, 'claude-sonnet-5-5')
  const img = (byAnchor(t, 'r1').content[0] as any).content[1]
  assert.equal(img.t, 'image')
  assert.deepEqual(store.getBlob(img.blob), Buffer.from('iVBORw0KGgo=', 'base64'))
  assert.equal(t.children.get(byAnchor(t, 'm4').id)!.length, 2)          // the edit branch
})

test('claude code: export round-trips byte for byte, including after a live append', () => {
  const { file, store, r } = ccSetup(claudeCodeLines(), '{"type":"user","uuid":"half')   // being written
  const complete = readFileSync(file, 'utf8').slice(0, readFileSync(file, 'utf8').lastIndexOf('\n') + 1)
  assert.equal(exportTree(store, store.load(r.tree)).data.toString(), complete)

  // the session goes on: finish the half line, add a reply
  const more = [
    JSON.stringify({ type: 'user', uuid: 'u5', parentUuid: 'u4', timestamp: '2026-12-01T11:00:00Z', sessionId: 'sess-1', message: { role: 'user', content: 'thanks' } }),
    JSON.stringify({ type: 'assistant', uuid: 'm7', parentUuid: 'u5', timestamp: '2026-12-01T11:00:01Z', sessionId: 'sess-1', message: { id: 'msg_9', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'np' }] } }),
  ]
  writeFileSync(file, complete + more.map(l => l + '\n').join(''))
  const r2 = claudeCode.importClaudeCode(store, file)
  assert.equal(r2.added, 2)
  assert.equal(claudeCode.importClaudeCode(store, file).added, 0)       // idempotent
  const t = store.load(r.tree)
  assert.equal(exportTree(store, t).data.toString(), readFileSync(file, 'utf8'))
  assert.deepEqual(byAnchor(t, 'u5').parents, [byAnchor(t, 'u4').id])   // links across chunks
})

test('claude code: context(n) is the exact uuid path, cut at compaction', () => {
  const { store, r } = ccSetup()
  const t = store.load(r.tree)
  const anchors = (ns: { source?: { anchor?: string } }[]) => ns.map(n => n.source!.anchor)
  assert.deepEqual(anchors(path(t, byAnchor(t, 'm5').id)), ['u1', 'm1', 'm2', 'm3', 'r1', 'm4', 'u2', 'm5'])
  assert.deepEqual(anchors(path(t, byAnchor(t, 'u4').id)), ['c1', 'cs1', 'u4'])
  assert.equal(ancestry(t, byAnchor(t, 'u4').id).length, 11)            // the canvas still sees the whole path

  const a = toAnthropic(store, path(t, byAnchor(t, 'm5').id))
  assert.deepEqual(a.messages.map(m => m.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant'])
  assert.deepEqual(a.messages[1].content.map((c: any) => c.type), ['text', 'tool_use'])   // msg_1's three lines merge
  assert.equal(a.messages[2].content[0].type, 'tool_result')
  assert.ok(a.transform.changes!.includes('dropped anthropic thinking'))
  const o = toOpenAI(store, path(t, byAnchor(t, 'm5').id))
  assert.ok(o.messages.every((m, i) => i === 0 || m.role !== o.messages[i - 1].role))
  assert.match(transcript(path(t, byAnchor(t, 'm5').id)), /→ Bash\(\{"command":"python plot.py"\}\)/)
})

test('chatgpt: tree with edit branch, tool call, inferred timestamps; export round-trips', () => {
  const dir = tmp()
  const file = join(dir, 'conversations.json')
  writeFileSync(file, JSON.stringify(chatgptConversations()))
  const store = new Store(join(dir, 'store'))
  const [r] = chatgpt.importChatGPT(store, file)
  const t = store.load(r.tree)
  assert.equal(t.nodes.size, 7)                                         // root (no message) is pass-through
  const sys = byAnchor(t, '/sys')
  assert.equal(sys.meta?.ts_inferred, true)
  assert.ok(turns(t).some(x => x.first === sys.id ? x.inferred : false) || turns(t).every(x => x.first !== sys.id))   // a card starting at a guessed time is marked
  assert.equal(t.children.get(sys.id)!.length, 2)                       // original and edited question
  assert.equal(byAnchor(t, '/c1').content[0].t, 'tool_use')
  assert.equal(byAnchor(t, '/o1').kind, 'tool_result')
  assert.equal(byAnchor(t, '/a2').meta?.current_leaf, true)
  assert.deepEqual(path(t, byAnchor(t, '/a2').id).map(n => n.source!.anchor!.split('/')[1]), ['sys', 'q1b', 'c1', 'o1', 'a2'])
  assert.deepEqual(JSON.parse(exportChatGPT(store, [t])), JSON.parse(readFileSync(file, 'utf8')))
  assert.equal(chatgpt.importChatGPT(store, file)[0].added, 0)
})

test('index: incremental sync, prefix lookup, full-text search, rebuild', () => {
  const { file, store, r } = ccSetup()
  const ix = new Index(store)
  assert.equal(ix.sync(), 13)
  assert.equal(ix.sync(), 0)
  assert.equal(ix.trees()[0].title, 'Plot trig functions')
  const hits = ix.search('tan')
  assert.ok(hits.some(h => /tan/.test(h.snip)))
  const id = byAnchor(store.load(r.tree), 'u2').id
  assert.deepEqual(ix.resolve(id.slice(0, 20)).map(h => h.id), [id])
  assert.deepEqual(ix.resolve('cc_sess').map(h => h.id), [r.tree])     // '_' is literal, not a wildcard
  assert.deepEqual(ix.resolve('ccXsess'), [])
  appendFileSync(file, JSON.stringify({ type: 'user', uuid: 'u9', parentUuid: 'u4', timestamp: '2026-12-02T00:00:00Z', sessionId: 'sess-1', message: { role: 'user', content: 'zebra' } }) + '\n')
  claudeCode.importClaudeCode(store, file)
  assert.equal(ix.sync(), 1)
  assert.equal(ix.search('zebra').length, 1)
  ix.close()
  assert.equal(Index.rebuild(store).trees()[0].nodes, 14)
})

test('claude code: parallel tool calls — every result is on the path, even if imported mid-batch', () => {
  const S = { sessionId: 'p', timestamp: '2026-12-01T10:00:00Z' }
  const L = (o: object) => JSON.stringify({ ...S, ...o })
  const asst = (uuid: string, parent: string, block: object) => L({ type: 'assistant', uuid, parentUuid: parent, message: { id: 'msg_p', role: 'assistant', model: 'claude-opus-5-5', content: [block] } })
  const res = (uuid: string, parent: string, tu: string) => L({ type: 'user', uuid, parentUuid: parent, sourceToolAssistantUUID: parent, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: 'ok ' + tu }] } })
  const first = [
    L({ type: 'user', uuid: 'q', parentUuid: null, message: { role: 'user', content: 'look at a and b' } }),
    asst('t1', 'q', { type: 'tool_use', id: 'A', name: 'Read', input: { f: 'a' } }),
    asst('t2', 't1', { type: 'tool_use', id: 'B', name: 'Read', input: { f: 'b' } }),
    res('r1', 't1', 'A'),                                     // hangs off its own call, not the last line
  ]
  const rest = [
    res('r2', 't2', 'B'),
    L({ type: 'assistant', uuid: 'n', parentUuid: 'r2', message: { id: 'msg_q', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'both read' }] } }),
  ]
  const { file, store, r } = ccSetup(first)
  writeFileSync(file, [...first, ...rest].map(l => l + '\n').join(''))
  claudeCode.importClaudeCode(store, file)
  const t = store.load(r.tree)
  const p = path(t, byAnchor(t, 'n').id)
  assert.deepEqual(p.map(n => n.source!.anchor), ['q', 't1', 't2', 'r1', 'r2', 'n'])
  assert.equal(byAnchor(t, 'r1').meta?.source_parent, 't1')
  assert.equal(t.children.get(byAnchor(t, 't1').id)!.length, 1)     // no false branch
  const a = toAnthropic(store, p)
  assert.deepEqual(a.messages[1].content.map((c: any) => c.id), ['A', 'B'])
  assert.deepEqual(a.messages[2].content.map((c: any) => c.tool_use_id), ['A', 'B'])

  // a fresh import of the whole file gives the same tree
  const fresh = new Store(join(tmp(), 's'))
  claudeCode.importClaudeCode(fresh, file)
  const f = fresh.load(r.tree)
  assert.deepEqual(path(f, byAnchor(f, 'n').id).map(n => n.id), p.map(n => n.id))
})

test('claude code: calls streamed one at a time are already a line and are left alone', () => {
  const S = { sessionId: 's', timestamp: '2026-12-01T10:00:00Z' }
  const L = (o: object) => JSON.stringify({ ...S, ...o })
  const asst = (uuid: string, parent: string, block: object) => L({ type: 'assistant', uuid, parentUuid: parent, message: { id: 'msg_s', role: 'assistant', model: 'm', content: [block] } })
  const res = (uuid: string, parent: string, tu: string) => L({ type: 'user', uuid, parentUuid: parent, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: 'ok' }] } })
  const { store, r } = ccSetup([
    L({ type: 'user', uuid: 'q', parentUuid: null, message: { role: 'user', content: 'go' } }),
    asst('t1', 'q', { type: 'tool_use', id: 'A', name: 'Read', input: {} }),
    res('r1', 't1', 'A'),
    asst('t2', 'r1', { type: 'tool_use', id: 'B', name: 'Read', input: {} }),
    res('r2', 't2', 'B'),
  ])
  const t = store.load(r.tree)
  assert.deepEqual(path(t, byAnchor(t, 'r2').id).map(n => n.source!.anchor), ['q', 't1', 'r1', 't2', 'r2'])
  assert.ok([...t.nodes.values()].every(n => !n.meta?.source_parent))
})

test('claude code: mixed — one call streamed, then two in parallel', () => {
  const S = { sessionId: 'x', timestamp: '2026-12-01T10:00:00Z' }
  const L = (o: object) => JSON.stringify({ ...S, ...o })
  const asst = (uuid: string, parent: string, block: object) => L({ type: 'assistant', uuid, parentUuid: parent, message: { id: 'msg_x', role: 'assistant', model: 'm', content: [block] } })
  const res = (uuid: string, parent: string, tu: string) => L({ type: 'user', uuid, parentUuid: parent, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: 'ok' }] } })
  const { store, r } = ccSetup([
    L({ type: 'user', uuid: 'q', parentUuid: null, message: { role: 'user', content: 'go' } }),
    asst('t1', 'q', { type: 'tool_use', id: 'A', name: 'Read', input: {} }),
    res('r1', 't1', 'A'),
    asst('t2', 'r1', { type: 'tool_use', id: 'B', name: 'Read', input: {} }),
    asst('t3', 't2', { type: 'tool_use', id: 'C', name: 'Read', input: {} }),
    res('r2', 't2', 'B'),
    res('r3', 't3', 'C'),
    L({ type: 'assistant', uuid: 'n', parentUuid: 'r3', message: { id: 'msg_y', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'done' }] } }),
  ])
  const t = store.load(r.tree)
  assert.deepEqual(path(t, byAnchor(t, 'n').id).map(n => n.source!.anchor), ['q', 't1', 'r1', 't2', 't3', 'r2', 'r3', 'n'])
  assert.ok([...t.children.values()].every(c => c.length === 1))
})

test('claude code: a message whose own lines branch (call 2 beside result 1)', () => {
  const S = { sessionId: 'y', timestamp: '2026-12-01T10:00:00Z' }
  const L = (o: object) => JSON.stringify({ ...S, ...o })
  const asst = (uuid: string, parent: string, block: object) => L({ type: 'assistant', uuid, parentUuid: parent, message: { id: 'msg_z', role: 'assistant', model: 'm', content: [block] } })
  const res = (uuid: string, parent: string, tu: string) => L({ type: 'user', uuid, parentUuid: parent, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: 'ok' }] } })
  const { store, r } = ccSetup([
    L({ type: 'user', uuid: 'q', parentUuid: null, message: { role: 'user', content: 'go' } }),
    asst('t1', 'q', { type: 'tool_use', id: 'A', name: 'Read', input: {} }),
    asst('t2', 't1', { type: 'tool_use', id: 'B', name: 'Read', input: {} }),
    res('r1', 't1', 'A'),
    asst('t3', 'r1', { type: 'tool_use', id: 'C', name: 'Read', input: {} }),
    res('r2', 't2', 'B'),
    res('r3', 't3', 'C'),
    L({ type: 'assistant', uuid: 'n', parentUuid: 'r3', message: { id: 'msg_w', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'done' }] } }),
  ])
  const t = store.load(r.tree)
  const p = path(t, byAnchor(t, 'n').id)
  assert.deepEqual(p.map(n => n.source!.anchor), ['q', 't1', 'r1', 't3', 't2', 'r2', 'r3', 'n'])
  assert.ok([...t.children.values()].every(c => c.length === 1))
  const a = toAnthropic(store, p)
  assert.deepEqual(a.transform.changes, [])                                // every call answered, nothing filled in
})

test('replay: a call with no recorded result gets an explicit error result', () => {
  const S = { sessionId: 'z', timestamp: '2026-12-01T10:00:00Z' }
  const L = (o: object) => JSON.stringify({ ...S, ...o })
  const { store, r } = ccSetup([
    L({ type: 'user', uuid: 'q', parentUuid: null, message: { role: 'user', content: 'go' } }),
    L({ type: 'assistant', uuid: 't1', parentUuid: 'q', message: { id: 'm1', role: 'assistant', model: 'm', content: [{ type: 'tool_use', id: 'A', name: 'Read', input: {} }] } }),
    L({ type: 'user', uuid: 'u2', parentUuid: 't1', message: { role: 'user', content: 'never mind' } }),
  ])
  const t = store.load(r.tree)
  const a = toAnthropic(store, path(t, byAnchor(t, 'u2').id))
  assert.deepEqual(a.messages[2].content[0], { type: 'tool_result', tool_use_id: 'A', content: [{ type: 'text', text: '[no result recorded]' }], is_error: true })
  assert.ok(a.transform.changes!.includes('missing tool results filled in'))
})

test('claude code: a compaction an older import left without a parent is re-linked', () => {
  const { store, r } = ccSetup()
  const c1 = byAnchor(store.load(r.tree), 'c1')
  store.append(r.tree, [{ e: 'meta', id: c1.id, ts: new Date().toISOString(), set: { parents: [] } }])   // as the old import stored it
  assert.deepEqual(byAnchor(store.load(r.tree), 'c1').parents, [])
  assert.equal(claudeCode.repairCompactions(store).length, 1)
  const t = store.load(r.tree)
  assert.deepEqual(byAnchor(t, 'c1').parents, [byAnchor(t, 'm6').id])
  assert.equal(claudeCode.repairCompactions(store).length, 0)
})

test('a note rewritten in place; a deleted node goes and its children move up to its parent', async () => {
  const { buildTree } = await import('../src/mod.ts')
  const n = (id: string, parents: string[], md: string) => ({ e: 'node' as const, node: { id, parents, ts: `2026-01-01T00:00:0${id.length}Z`, kind: 'message' as const, role: 'user' as const,
    actor: { provider: 'user', agent: 'editor' }, content: [{ t: 'text' as const, md }] } })
  const ts = '2026-01-02T00:00:00Z'
  const t = buildTree([n('a', [], 'one'), n('bb', ['a'], 'two'), n('ccc', ['bb'], 'three'),
    { e: 'meta', id: 'a', ts, set: { content: [{ t: 'text', md: 'ONE' }] } },
    { e: 'meta', id: 'bb', ts, set: { deleted: true } }], 't')
  assert.deepEqual(t.nodes.get('a')!.content, [{ t: 'text', md: 'ONE' }])
  assert.equal(t.nodes.get('a')!.meta?.content, undefined)
  assert.equal(t.nodes.has('bb'), false)
  assert.deepEqual(t.nodes.get('ccc')!.parents, ['a'])
  assert.deepEqual(t.children.get('a'), ['ccc'])
  const back = buildTree([n('a', [], 'one'), n('bb', ['a'], 'two'), { e: 'meta', id: 'bb', ts, set: { deleted: true } }, { e: 'meta', id: 'bb', ts, set: { deleted: null } }], 't')
  assert.equal(back.nodes.has('bb'), true)
})

test('claude code: a turn after an API error continues from the error, not beside it', () => {
  const S = { sessionId: 'e', timestamp: '2026-12-01T10:00:00Z' }
  const L = (o: object) => JSON.stringify({ ...S, ...o })
  const user = (uuid: string, parent: string | null, text: string) => L({ type: 'user', uuid, parentUuid: parent, message: { role: 'user', content: text } })
  const asst = (uuid: string, parent: string, text: string) => L({ type: 'assistant', uuid, parentUuid: parent, message: { id: 'm' + uuid, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] } })
  const err = (uuid: string, parent: string) => L({ type: 'assistant', uuid, parentUuid: parent, isApiErrorMessage: true, error: 'unknown', message: { id: 'x' + uuid, role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: Request timed out (your computer went to sleep?)' }] } })
  const { file, store, r } = ccSetup([
    user('q1', null, 'one'), asst('a1', 'q1', 'reply one'),
    user('q2', 'a1', 'two'), err('e1', 'q2'),
    user('q3', 'q2', 'two again'), err('e2', 'q3'),
    user('q4', 'q3', 'two once more'), asst('a4', 'q4', 'reply two'),
  ])
  let t = store.load(r.tree)
  assert.deepEqual(path(t, byAnchor(t, 'a4').id).map(n => n.source!.anchor), ['q1', 'a1', 'q2', 'e1', 'q3', 'e2', 'q4', 'a4'])
  assert.ok([...t.children.values()].every(c => c.length === 1))
  // a fork the user makes (from a1, which already has a reply) stays a fork
  appendFileSync(file, user('q5', 'a1', 'other way') + '\n')
  claudeCode.importClaudeCode(store, file)
  t = store.load(r.tree)
  assert.equal(t.children.get(byAnchor(t, 'a1').id)!.length, 2)
})
