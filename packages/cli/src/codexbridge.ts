// One Codex turn through `codex app-server` (the installed CLI, signed in its own way: nothing of its
// credentials is read here), written to stdout as `codex exec --json` would write it, plus the text as it
// comes: `exec --json` gives a message only once it is finished, so a long answer showed nothing for
// minutes and then all of it. Run detached by the server (detach.ts) with the prompt on stdin, so the turn
// goes on if the server stops. If the app server can't be started (an older Codex), `codex exec` runs.
//
//   node codexbridge.ts '{"bin":"codex","cwd":"…","session":"…","fork":false,"model":"…","effort":"…"}' < prompt
//
// Lines out (JSON): thread.started {thread_id}, turn.started, item.started / item.completed {item: exec's
// shape}, item.delta {item_id, delta} (answer text), item.reasoning_delta {item_id, delta}, error,
// turn.failed, turn.completed. Exit 0 when the turn completed, 1 if it failed.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

interface Cfg { bin: string; cwd: string; session?: string; fork?: boolean; model?: string; effort?: string
  perm?: { tokenFile: string; run: string }                 // where to ask the user (perms.ts), if anywhere
  settings?: { sandbox?: string; approvalPolicy?: string; config?: Record<string, unknown> } }
const cfg: Cfg = JSON.parse(process.argv[2] ?? '{}')
const prompt = readFileSync(0, 'utf8')
const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n')

/** The user's answer to an approval, asked in prompt-tree's page ('allow', 'session' or 'deny'); with
 *  nowhere to ask, denied. Asked again if the server restarts meanwhile. */
async function askUser(tool: string, input: unknown, kind: string): Promise<'allow' | 'session' | 'deny'> {
  if (!cfg.perm) return 'deny'
  const id = randomUUID(), until = Date.now() + 24 * 3600_000
  const call = async (path: string, body?: unknown) => {
    const j = JSON.parse(readFileSync(cfg.perm!.tokenFile, 'utf8'))
    const r = await fetch(`http://127.0.0.1:${j.port}${path}`, body === undefined ? { headers: { authorization: `token ${j.token}` } }
      : { method: 'POST', headers: { authorization: `token ${j.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!r.ok) throw new Error(String(r.status))
    return r.json()
  }
  let asked = false
  while (Date.now() < until) {
    try {
      if (!asked) { await call('/api/perm/ask', { id, run: cfg.perm.run, agent: 'codex', tool, input, kind, cwd: cfg.cwd }); asked = true }
      const r = await call(`/api/perm/wait?id=${id}`)
      if (r.missing) { asked = false; continue }
      if (r.decision) return r.decision.behavior !== 'allow' ? 'deny' : r.decision.always ? 'session' : 'allow'
    } catch { asked = false; await new Promise(x => setTimeout(x, 2000)) }
  }
  return 'deny'
}

/** `codex exec --json`, as before: for a Codex without the app server. */
let fellBack = false
function viaExec(): void {
  if (fellBack) return
  fellBack = true
  const common = ['--json', '--skip-git-repo-check', ...(cfg.model ? ['-m', cfg.model] : []), ...(cfg.effort && /^[a-z]+$/.test(cfg.effort) ? ['-c', `model_reasoning_effort="${cfg.effort}"`] : [])]
  const args = cfg.session ? ['exec', cfg.fork ? 'fork' : 'resume', ...common, cfg.session, '-'] : ['exec', ...common, '-']
  const c = spawn(cfg.bin, args, { cwd: cfg.cwd, stdio: ['pipe', 'inherit', 'inherit'] })
  c.stdin.end(prompt)
  c.on('exit', code => process.exit(code ?? 1))
  c.on('error', () => process.exit(127))
}

// exec's item shapes (what clis.ts reads), from the app server's
const snake = (t: string) => t.replace(/[A-Z]/g, c => '_' + c.toLowerCase())
function execItem(it: any): any {
  const type = snake(String(it.type ?? ''))
  switch (it.type) {
    case 'agentMessage': return { id: it.id, type, text: it.text }
    case 'reasoning': return { id: it.id, type, text: [...(it.summary ?? []), ...(it.summary?.length ? [] : it.content ?? [])].join('\n\n') }
    case 'commandExecution': return { id: it.id, type, command: it.command, status: it.status, exit_code: it.exitCode }
    case 'mcpToolCall': return { id: it.id, type, server: it.server, tool: it.tool, arguments: it.arguments, status: it.error ? 'failed' : it.status }
    case 'webSearch': return { id: it.id, type, query: it.query ?? it.action?.query ?? '' }
    case 'fileChange': return { id: it.id, type, changes: (it.changes ?? []).map((c: any) => ({ path: c.path, kind: c.kind })), status: it.status }
    default: return { id: it.id, type }
  }
}

function viaAppServer(): void {
  const c = spawn(cfg.bin, ['app-server'], { cwd: cfg.cwd, stdio: ['pipe', 'pipe', 'inherit'] })
  let started = false, ended = false, buf = '', seq = 0
  const waiting = new Map<number, (r: any, e?: any) => void>()
  const call = (method: string, params: unknown) => new Promise<any>((res, rej) => {
    const id = ++seq
    waiting.set(id, (r, e) => (e ? rej(new Error(e.message ?? String(e))) : res(r)))
    c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const reply = (id: unknown, result: unknown) => c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
  const end = (code: number) => { if (ended) return; ended = true; try { c.kill() } catch { /* gone */ } process.exit(code) }
  const fail = (msg: string) => { out({ type: 'turn.failed', error: { message: msg } }); end(1) }

  c.on('error', () => (started ? fail('codex app-server could not be started') : viaExec()))
  c.on('exit', () => { if (!started) viaExec(); else if (!ended) fail('codex app-server stopped before the turn ended') })
  // (stopped from outside, the server's Stop: the app server goes too)
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(s, () => end(143))

  /** An approval Codex asks for: the user's answer, in the shape the request wants (undefined: unknown). */
  const approve = async (method: string, p: any): Promise<unknown> => {
    const cmd = Array.isArray(p.command) ? p.command.join(' ') : p.command
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const a = await askUser('Bash', { command: cmd ?? '', cwd: p.cwd, reason: p.reason }, 'command')
        return { decision: a === 'session' ? 'acceptForSession' : a === 'allow' ? 'accept' : 'decline' }
      }
      case 'item/fileChange/requestApproval': {
        const a = await askUser('Edit', { reason: p.reason, grantRoot: p.grantRoot, file_path: p.grantRoot }, 'files')
        return { decision: a === 'session' ? 'acceptForSession' : a === 'allow' ? 'accept' : 'decline' }
      }
      case 'execCommandApproval': case 'applyPatchApproval': {
        const a = await askUser(method === 'execCommandApproval' ? 'Bash' : 'Edit', method === 'execCommandApproval' ? { command: cmd ?? '', cwd: p.cwd, reason: p.reason } : { reason: p.reason, changes: Object.keys(p.fileChanges ?? {}) }, method === 'execCommandApproval' ? 'command' : 'files')
        return { decision: a === 'session' ? 'approved_for_session' : a === 'allow' ? 'approved' : { denied: { rejection: 'Denied in prompt-tree.' } } }
      }
      default: return undefined
    }
  }
  const onNote = (method: string, p: any) => {
    switch (method) {
      case 'turn/started': return out({ type: 'turn.started' })
      case 'item/started': return out({ type: 'item.started', item: execItem(p.item) })
      case 'item/completed': return out({ type: 'item.completed', item: execItem(p.item) })
      case 'item/agentMessage/delta': return out({ type: 'item.delta', item_id: p.itemId, delta: p.delta })
      case 'item/reasoning/summaryTextDelta': return out({ type: 'item.reasoning_delta', item_id: p.itemId, delta: p.delta })
      case 'turn/plan/updated': return out({ type: 'item.completed', item: { id: `plan-${p.turnId}`, type: 'todo_list', items: (p.plan ?? []).map((s: any) => ({ text: s.step, completed: s.status === 'completed' })) } })
      case 'error': if (!p.willRetry) out({ type: 'error', message: p.error?.message ?? 'Codex failed' }); return
      case 'turn/completed': {
        const t = p.turn ?? {}
        if (t.status === 'failed' || t.error) return fail(t.error?.message ?? 'the turn failed')
        out({ type: 'turn.completed' })
        return end(t.status === 'interrupted' ? 130 : 0)
      }
    }
  }
  c.stdout.on('data', d => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
      if (!l) continue
      let m: any
      try { m = JSON.parse(l) } catch { continue }
      if (m.id !== undefined && m.method) {           // a request of the server's: an approval, asked in the page
        void approve(m.method, m.params ?? {}).then(r => (r === undefined
          ? c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported by prompt-tree' } }) + '\n')
          : reply(m.id, r)))
      } else if (m.id !== undefined) { const w = waiting.get(m.id); waiting.delete(m.id); w?.(m.result, m.error) }
      else if (m.method) onNote(m.method, m.params ?? {})
    }
  })

  const slow = setTimeout(() => { if (!started) c.kill() }, 20_000)   // (an app server that never answers: exec)
  ;(async () => {
    try { await call('initialize', { clientInfo: { name: 'prompt-tree', title: 'prompt-tree', version: '0' }, capabilities: null }) }
    catch { c.kill(); return }                        // (no app server: exec, from the exit handler)
    started = true
    clearTimeout(slow)
    c.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n')
    try {
      // the project's settings (perms.ts: <root>/.prompt-tree/codex.json), else Codex's own config; with
      // nowhere to ask, it never asks (as `exec` did)
      const st = cfg.settings ?? {}
      const over = { cwd: cfg.cwd, ...(st.approvalPolicy ? { approvalPolicy: st.approvalPolicy } : cfg.perm ? {} : { approvalPolicy: 'never' }),
        ...(st.sandbox ? { sandbox: st.sandbox } : {}), ...(st.config ? { config: st.config } : {}), ...(cfg.model ? { model: cfg.model } : {}) }
      const r = !cfg.session ? await call('thread/start', over)
        : cfg.fork ? await call('thread/fork', { threadId: cfg.session, ...over })
        : await call('thread/resume', { threadId: cfg.session, excludeTurns: true, ...over })
      const thread = r?.thread?.id
      if (!thread) return fail('Codex started no thread')
      out({ type: 'thread.started', thread_id: thread })
      await call('turn/start', { threadId: thread, input: [{ type: 'text', text: prompt }], ...(cfg.effort && /^[a-z]+$/.test(cfg.effort) ? { effort: cfg.effort } : {}) })
    } catch (e) { fail((e as Error).message) }
  })()
}

viaAppServer()
