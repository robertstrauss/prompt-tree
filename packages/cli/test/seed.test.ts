import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A stand-in for `claude -p --session-id <id>`: writes the session file where claude would, echoes the prompt.
const FAKE = `#!/usr/bin/env node
const a = process.argv.slice(2), id = a[a.indexOf('--session-id') + 1]
let p = ''
process.stdin.on('data', d => (p += d)).on('end', () => {
  const fs = require('node:fs'), path = require('node:path')
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  const ts = new Date().toISOString(), base = { sessionId: id, cwd: process.cwd(), timestamp: ts }
  fs.writeFileSync(path.join(dir, id + '.jsonl'), [
    { ...base, type: 'user', uuid: 'u1', parentUuid: null, message: { role: 'user', content: p } },
    { ...base, type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'continued' }] } },
  ].map(o => JSON.stringify(o)).join('\\n') + '\\n')
  console.log(JSON.stringify({ type: 'result', is_error: false }))
})
`

test('Claude Code continues a local-model turn in a new session seeded with the transcript, linked to it', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pt-seed-')))
  const bin = join(dir, 'claude.cjs'); writeFileSync(bin, FAKE); chmodSync(bin, 0o755)
  process.env.PT_CLAUDE = bin
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'cfg')
  const work = join(dir, 'work'); mkdirSync(work)
  const { startSeededRun } = await import('../src/agent.ts')
  const { Store, claudeCode, graph, path, transcript, seedPrompt, splitSeed, oneLine } = await import('../../core/src/mod.ts')
  const store = new Store(join(dir, 'home'))
  const t0 = '2026-01-01T00:00:00.000Z'
  store.append('t', [{ e: 'tree', tree: { id: 't', created: t0 } },
    { e: 'node', node: { id: 'a', parents: [], ts: t0, kind: 'message', role: 'user', content: [{ t: 'text', md: 'what is 2+2' }] } },
    { e: 'node', node: { id: 'b', parents: ['a'], ts: t0, kind: 'message', role: 'assistant', actor: { provider: 'ollama', model: 'ollama/gemma' }, content: [{ t: 'text', md: 'four' }], source: { adapter: 'prompt-tree', uri: 'x' } } }])
  const prompt = seedPrompt(transcript(path(store.load('t'), 'b')), 'and 3+3?')
  let seeded = ''
  const run = startSeededRun({ prompt, cwd: work, model: 'claude-opus-5-5' }, f => { claudeCode.importClaudeCode(store, f); return 'ok' }, f => {
    claudeCode.importClaudeCode(store, f)
    seeded = claudeCode.treeIdFor(f)
    store.append(seeded, [{ e: 'meta', id: seeded, ts: t0, set: { seeded_from: { tree: 't', node: 'b' } } }])
  })
  const done = await new Promise<any>(ok => run.listeners.add(l => { const e = JSON.parse(l); if (e.type === 'pt_done') ok(e) }))
  assert.equal(done.error, undefined)
  assert.equal(done.turn, 'ok')
  const g = graph(store.treeIds().map(i => store.load(i)))
  const root = g.turns.find(t => t.group === seeded && !t.parent?.startsWith(seeded))!
  assert.equal(root.spawn, 'seed')
  assert.equal(root.parent, g.turnAt('t', 'b'))
  assert.equal(root.title, 'and 3+3?')
  const st = store.load(seeded), first = st.nodes.get(st.roots[0])!
  const s = splitSeed((first.content[0] as any).md)
  assert.match(s.seed!, /what is 2\+2[\s\S]*four/)
  assert.equal(s.prompt, 'and 3+3?')
  assert.equal(oneLine((first.content[0] as any).md, 80), 'and 3+3?')
})
