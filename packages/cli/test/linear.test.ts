// A chat with several agents in it (SPEC §15.ae): the whole server, a stand-in `claude` and a stand-in
// local model. Claude → local → Claude → a command → Claude stays one line, in one Claude session.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'

const FAKE = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), { randomUUID } = require('node:crypto')
const a = process.argv.slice(2), r = a.indexOf('--resume'), id = a[(r >= 0 ? r : a.indexOf('--session-id')) + 1]
if (a.includes('--no-session-persistence')) process.exit(1)            // (asked for a title)
let p = ''
process.stdin.on('data', d => (p += d)).on('end', () => {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  const f = path.join(dir, id + '.jsonl'), old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\\n').map(l => JSON.parse(l)) : []
  const u = randomUUID(), n = old.filter(o => o.type === 'assistant').length + 1
  const base = { sessionId: id, cwd: process.cwd() }
  fs.appendFileSync(f, [
    { ...base, timestamp: new Date().toISOString(), type: 'user', uuid: u, parentUuid: old.at(-1)?.uuid ?? null, message: { role: 'user', content: p } },
    { ...base, timestamp: new Date(Date.now() + 1).toISOString(), type: 'assistant', uuid: randomUUID(), parentUuid: u, message: { role: 'assistant', id: randomUUID(), model: 'claude-opus-5-5', content: [{ type: 'text', text: 'claude reply ' + n }] } },
  ].map(o => JSON.stringify(o) + '\\n').join(''))
  console.log(JSON.stringify({ type: 'result', is_error: false }))
})
`

test('switching agents keeps one line: sessions are reused, told only what they missed', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pt-linear-')))
  const bin = join(dir, 'claude.cjs'); writeFileSync(bin, FAKE); chmodSync(bin, 0o755)
  const work = join(dir, 'work'); mkdirSync(work)
  const seen: any[] = []
  const llm = createServer((req, res) => {
    let b = ''
    req.on('data', d => (b += d)).on('end', () => {
      seen.push(JSON.parse(b || '{}'))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `qwen reply ${seen.length}` } }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>(ok => llm.listen(0, '127.0.0.1', ok))
  Object.assign(process.env, { PT_CLAUDE: bin, CLAUDE_CONFIG_DIR: join(dir, 'cfg'), PT_NO_IMPORT: '1', PT_PLAIN_SHELL: '1', PT_TOKEN: 'a-token-for-this-test', SHELL: '/bin/bash',
    PT_OPENAI_BASE: `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1` })
  const { serve } = await import('../src/serve.ts')
  const { Store } = await import('../../core/src/mod.ts')
  const probe = createServer(); await new Promise<void>(ok => probe.listen(0, '127.0.0.1', ok))
  const port = (probe.address() as AddressInfo).port; await new Promise(ok => probe.close(ok))
  const srv = serve(new Store(join(dir, 'home')), port)
  await new Promise<void>(ok => (srv.listening ? ok() : srv.once('listening', () => ok())))
  const call = async (p: string, b?: object) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { ...(b ? { method: 'POST', body: JSON.stringify(b) } : {}), headers: { authorization: 'token a-token-for-this-test', 'content-type': 'application/json' } })
    const j = await r.json() as any
    assert.ok(r.ok, JSON.stringify(j)); return j
  }
  const ended = async (p: string, b: object) => {
    const { run } = await call(p, b)
    const t = await (await fetch(`http://127.0.0.1:${port}/api/run/${run}`, { headers: { authorization: 'token a-token-for-this-test' } })).text()
    const done = t.split('\n').filter(l => l.includes('"pt_done"')).map(l => JSON.parse(l.slice(6)))[0]
    assert.equal(done.error, undefined)
    const g = await call('/api/graph'), turn = g.turns.find((x: any) => x.id === done.turn)
    assert.ok(turn, `the turn it ended at is in the graph: ${JSON.stringify(done)}`)
    return { g, turn }
  }
  const CLAUDE = 'claude-opus-5-5', QWEN = 'custom/qwen3'
  const send = (turn: any, model: string, text: string, more: object = {}) => ended('/api/send', { tree: turn.group, node: turn.last, model, text, ...more })
  const sessions = () => readdirSync(join(dir, 'cfg', 'projects')).flatMap(d => readdirSync(join(dir, 'cfg', 'projects', d)).map(f => join(dir, 'cfg', 'projects', d, f)))
  const prompts = (f: string) => readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(o => o.type === 'user').map(o => o.message.content as string)
  try {
    let r = await ended('/api/new', { cwd: work, model: CLAUDE, text: 'first question' })
    const group = r.turn.group
    r = await send(r.turn, QWEN, 'qwen, go on')
    assert.deepEqual(seen[0].messages.map((m: any) => m.content), ['first question', 'claude reply 1', 'qwen, go on'])
    r = await send(r.turn, QWEN, 'and more')
    r = await send(r.turn, CLAUDE, 'back to you')

    // the same Claude session, told what Qwen and the user said, not what it knew already
    assert.equal(sessions().length, 1)
    let p = prompts(sessions()[0]).at(-1)!
    assert.match(p, /^<since-your-last-reply ref="/)
    assert.match(p, /<user_message>\nqwen, go on\n<\/user_message>[\s\S]*<qwen_response model="custom\/qwen3">\nqwen reply 1\n<\/qwen_response>[\s\S]*and more[\s\S]*qwen reply 2/)
    assert.ok(!p.includes('claude reply 1') && !p.includes('first question'))
    assert.ok(p.endsWith('\n\nback to you'))

    r = await send(r.turn, 'shell', 'echo out-of-shell')
    const shell = r.turn
    r = await send(r.turn, CLAUDE, 'what did it print?')
    p = prompts(sessions()[0]).at(-1)!
    assert.match(p, /<shell_command cwd="[^"]+">\n\$ echo out-of-shell\nout-of-shell\n<\/shell_command>/)
    assert.equal(sessions().length, 1)

    // the command rewritten after Claude saw it: the new version is sent along
    await call('/api/rewrite', { tree: shell.tree, node: shell.last, to: 'echo rewritten' })
    r = await send(r.turn, CLAUDE, 'again?')
    p = prompts(sessions()[0]).at(-1)!
    assert.match(p, /<updated_shell_command[^>]*>\n\$ echo rewritten\nrewritten\n/)
    r = await send(r.turn, CLAUDE, 'plain')
    assert.equal(prompts(sessions()[0]).at(-1), 'plain')

    // the local model gets the whole line, without the tags and with the command's output
    r = await send(r.turn, QWEN, 'sum up')
    const all = seen.at(-1).messages.map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    assert.ok(!all.includes('since-your-last-reply')); assert.ok(all.includes('back to you') && all.includes('rewritten'))

    // one chat, one line, the tags never shown, each turn saying who answered
    const ts = r.g.turns.filter((t: any) => t.group === group)
    assert.equal(r.g.trees.length, 1)
    const kids = new Map<string, number>(); for (const t of ts) if (t.parent) kids.set(t.parent, (kids.get(t.parent) ?? 0) + 1)
    assert.ok([...kids.values()].every(k => k === 1))
    assert.equal(ts.filter((t: any) => !t.parent).length, 1)
    assert.ok(ts.every((t: any) => !JSON.stringify([t.title, t.preview]).includes('since-your')))
    assert.deepEqual(ts.sort((a: any, b: any) => (a.ts < b.ts ? -1 : 1)).map((t: any) => t.agent ?? t.title.slice(0, 6)), ['claude-code', QWEN, QWEN, 'claude-code', '$ echo', 'claude-code', 'claude-code', 'claude-code', QWEN])

    // an explicit branch is one; from a local model's chat, Claude's new session joins that chat
    const first = ts.find((t: any) => t.title === 'first question')
    r = await send(first, QWEN, 'a fork', { branch: true })
    assert.equal(r.turn.parent, first.id)
    let l = await ended('/api/new', { cwd: work, model: QWEN, text: 'started local' })
    l = await send(l.turn, CLAUDE, 'claude, take it')
    assert.equal(sessions().length, 2)
    const lg = l.turn.group
    assert.ok(lg.startsWith('pt_'))
    const path = await call(`/api/path/${lg}/${l.turn.last}`)
    assert.equal(path.length, 4)
    l = await send(l.turn, QWEN, 'mine again')
    l = await send(l.turn, CLAUDE, 'yours again')
    assert.equal(sessions().length, 2)                               // (the session made for it goes on)
    assert.equal(l.turn.group, lg)
    assert.ok(!l.g.trees.find((t: any) => t.id === lg).merged.includes(lg))
    // a note put in between the two agents' turns sits there
    const lt = l.g.turns.filter((t: any) => t.group === lg), a = lt.find((t: any) => t.title === 'mine again'), z = lt.find((t: any) => t.title === 'yours again')
    const ins = await call('/api/insert', { tree: lg, after: a.last, before: z.first, text: 'a note between' })
    const g2 = await call('/api/graph')
    assert.equal(g2.turns.find((t: any) => t.id === z.id).parent, ins.turn)
    await call('/api/delete', { tree: lg, node: ins.node })
    assert.equal((await call('/api/graph')).turns.find((t: any) => t.id === z.id).parent, a.id)
  } finally { srv.closeAllConnections(); srv.close(); llm.close(); setTimeout(() => process.exit(), 500).unref() }
})
