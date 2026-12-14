// Claude Code's permission prompts, answered in prompt-tree's page. A tiny MCP server (stdio) that a
// turn's `claude` starts (--mcp-config, --permission-prompt-tool mcp__pt_perm__approve): each prompt it
// would show goes to the prompt-tree server, which shows it in the chat; this waits for the answer and
// gives it back. Asks again (same id) if the server restarts meanwhile, so a turn never hangs on a lost
// question; without an answer for a day, it is denied.
//
// env: PT_TOKEN_FILE (the server's <store>/auth/server.json: its address and token), PT_RUN (the turn's run).
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const RUN = process.env.PT_RUN ?? ''
const server = () => { const j = JSON.parse(readFileSync(process.env.PT_TOKEN_FILE ?? '', 'utf8')); return { base: `http://127.0.0.1:${j.port}`, token: String(j.token) } }
const call = async (path: string, body?: unknown) => {
  const { base, token } = server()
  const r = await fetch(base + path, body === undefined ? { headers: { authorization: `token ${token}` } }
    : { method: 'POST', headers: { authorization: `token ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** The user's answer: { behavior: 'allow', updatedInput } or { behavior: 'deny', message }. */
async function ask(tool: string, input: unknown, toolUseId?: string): Promise<unknown> {
  const id = randomUUID(), until = Date.now() + 24 * 3600_000
  let asked = false
  while (Date.now() < until) {
    try {
      if (!asked) { await call('/api/perm/ask', { id, run: RUN, agent: 'claude', tool, input, toolUseId, cwd: process.cwd() }); asked = true }
      const r = await call(`/api/perm/wait?id=${encodeURIComponent(id)}`)          // (held up to ~25 s)
      if (r.missing) { asked = false; continue }                                    // (the server restarted: ask again)
      if (r.decision) return r.decision.behavior === 'allow'
        ? { behavior: 'allow', updatedInput: input }
        : { behavior: 'deny', message: r.decision.message || 'Denied in prompt-tree.' }
    } catch { asked = false; await sleep(2000) }                                    // (the server is away: wait for it)
  }
  return { behavior: 'deny', message: 'No answer in prompt-tree.' }
}

// ---- MCP over stdio: newline-delimited JSON-RPC ----
const send = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n')
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', d => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
    if (l) { try { void handle(JSON.parse(l)) } catch { /* not JSON */ } }
  }
})
process.stdin.on('end', () => process.exit(0))

async function handle(m: any) {
  if (m.id === undefined) return                                                    // a notification
  const ok = (result: unknown) => send({ jsonrpc: '2.0', id: m.id, result })
  switch (m.method) {
    case 'initialize': return ok({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'pt_perm', version: '1' } })
    case 'ping': return ok({})
    case 'tools/list': return ok({ tools: [{
      name: 'approve', description: 'Ask the prompt-tree user to allow or deny a tool use.',
      inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
    }] })
    case 'tools/call': {
      const a = m.params?.arguments ?? {}
      const answer = await ask(String(a.tool_name ?? ''), a.input ?? {}, a.tool_use_id)
      return ok({ content: [{ type: 'text', text: JSON.stringify(answer) }] })
    }
    default: return send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'unknown method' } })
  }
}
