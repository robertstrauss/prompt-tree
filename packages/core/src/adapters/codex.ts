// Codex CLI sessions (SPEC §1.4): ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl, one session per file.
//
// A rollout is a log of typed lines. `session_meta` names the session and its folder, `turn_context`
// the model, and `response_item` lines are what the model saw and said, in order: messages (user,
// developer, assistant), reasoning, tool calls and their outputs, compactions. Each response item
// becomes a node chained after the one before (a rollout has no branches of its own; a resumed or
// forked session is a file of its own). The file's new lines are kept verbatim as a chunk, as for
// Claude Code, so re-importing a session still being written adds only what is new.
import { existsSync, readdirSync, readFileSync, statSync, openSync, fstatSync, readSync, closeSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Block, Event, Node } from '../types.ts'
import type { Store } from '../store.ts'
import { importId } from '../ulid.ts'
import { splitSeed } from '../turns.ts'

export const FORMAT = 'codex-rollout-jsonl'
const ADAPTER = 'codex'

export const defaultDir = () => join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions')

/** Every rollout file under the sessions folder, oldest first. */
export function sessionFiles(dir = defaultDir()): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    let es
    try { es = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/^rollout-.*\.jsonl$/.test(e.name)) out.push(p)
    }
  }
  if (existsSync(dir)) walk(dir)
  return out.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
}

export interface ImportResult { tree: string; added: number; lines: number; skipped?: string }

/** Text Codex itself puts in a user message (its environment, instructions files): context, not a prompt. */
const injected = (t: string) => /^\s*<(environment_context|user_instructions|permissions|turn_aborted|user_shell_command)\b/.test(t) || /^\s*# AGENTS\.md instructions/.test(t)

const textOf = (content: any[]): string =>
  (Array.isArray(content) ? content : []).map(c => (typeof c?.text === 'string' ? c.text : '')).filter(Boolean).join('\n\n')

const parseArgs = (s: unknown) => { if (typeof s !== 'string') return s; try { return JSON.parse(s) } catch { return s } }

/** A turn begun and not ended (no task_complete or turn_aborted after its task_started): the process
 *  stopped mid-turn (killed, or the machine slept), or it is still working. When it last wrote. */
function openTurn(objs: any[]): { open?: string } {
  let open = false, last: string | undefined
  for (const o of objs) {
    if (o?.timestamp) last = o.timestamp
    const t = o?.type === 'event_msg' ? o.payload?.type : undefined
    if (t === 'task_started') open = true
    else if (t === 'task_complete' || t === 'turn_aborted') open = false
  }
  return open && last ? { open: last } : {}
}

/** What a Codex session is doing now, from the end of its file: thinking, running a command, writing. */
export function codexDoing(file: string): { what: string; since?: string } {
  let tail = ''
  try {
    const fd = openSync(file, 'r'), size = fstatSync(fd).size, n = Math.min(size, 256 << 10), b = Buffer.alloc(n)
    readSync(fd, b, 0, n, size - n); closeSync(fd); tail = b.toString('utf8')
  } catch { return { what: 'working' } }
  const objs = tail.split('\n').slice(1).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i], p = o.payload ?? {}, since = o.timestamp
    if (o.type !== 'response_item') continue
    if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') return { what: 'thinking', since }
    if (p.type === 'reasoning') return { what: 'thinking', since }
    if (p.type === 'web_search_call') return { what: 'searching the web', since }
    if (p.type === 'custom_tool_call') return { what: p.name === 'apply_patch' ? 'editing files' : `using ${p.name}`, since }
    if (p.type === 'function_call') {
      const a = parseArgs(p.arguments) as any
      const cmd = a?.cmd ?? a?.command
      const c = Array.isArray(cmd) ? cmd.slice(cmd[0] === 'bash' && cmd[1] === '-lc' ? 2 : 0).join(' ') : typeof cmd === 'string' ? cmd : ''
      return { what: c ? `running \`${c.split('\n')[0].slice(0, 80)}\`` : p.name === 'write_stdin' ? 'waiting on a command' : `using ${p.name}`, since }
    }
    if (p.type === 'message' && p.role === 'assistant') return { what: 'writing', since }
    if (p.type === 'message' && p.role === 'user') return { what: 'thinking', since }
  }
  return { what: 'working' }
}

export function importCodex(store: Store, file: string): ImportResult {
  const buf = readFileSync(file)
  const end = buf.lastIndexOf(0x0a) + 1               // a session being written may end mid-line
  const text = buf.subarray(0, end).toString('utf8')
  const lines = text ? text.slice(0, -1).split('\n') : []
  const objs = lines.map(l => { try { return JSON.parse(l) } catch { return null } })

  const meta = objs.find(o => o?.type === 'session_meta')?.payload
  const sid: string | undefined = meta?.id ?? meta?.session_id
  if (!sid) return { tree: '', added: 0, lines: 0, skipped: 'no session_meta line' }
  const treeId = `cx_${sid}`
  const tree = store.hasTree(treeId) ? store.load(treeId) : null
  const have = tree ? tree.chunks.reduce((s, c) => s + (c.lines ?? 0), 0) : 0
  if (lines.length < have) return { tree: treeId, added: 0, lines: 0, skipped: `file has ${lines.length} lines, store has ${have}: was it rewritten?` }
  const now = new Date().toISOString()
  const events: Event[] = []
  if (!tree) events.push({ e: 'tree', tree: { id: treeId, adapter: ADAPTER, uri: file, created: meta.timestamp ?? objs.find(o => o?.timestamp)?.timestamp ?? now } })
  if (lines.length > have) events.push({ e: 'chunk', format: FORMAT, ref: store.putBlob(lines.slice(have).map(l => l + '\n').join('')), lines: lines.length - have, ts: now })
  // who started it: a sub-session (a subagent, or the guardian that reviews an action before it is
  // approved) names its parent thread and what it is
  const sub = typeof meta.source === 'object' ? meta.source?.subagent : undefined
  const codexMeta = { session: sid, cli: meta.cli_version, originator: meta.originator,
    ...(meta.parent_thread_id ? { parent: meta.parent_thread_id } : {}),
    ...(meta.thread_source ? { thread_source: meta.thread_source } : {}),
    ...(sub ? { subagent: typeof sub === 'string' ? sub : sub.other ?? Object.keys(sub)[0] ?? 'subagent' } : {}),
    started: meta.timestamp, ...openTurn(objs) }
  if (meta.cwd && (tree?.meta.cwd !== meta.cwd || JSON.stringify(tree?.meta.codex) !== JSON.stringify(codexMeta)))
    events.push({ e: 'meta', id: treeId, ts: now, set: { cwd: meta.cwd, codex: codexMeta } })

  let model: string | undefined, prev: string | undefined, added = 0, title: string | undefined
  objs.forEach((o, i) => {
    if (o?.type === 'turn_context' && o.payload?.model) model = o.payload.model
    if (o?.type !== 'response_item') return
    const p = o.payload ?? {}
    const ts: string = o.timestamp ?? now
    const node = toNode(p, model)
    if (!node) return
    const id = importId(ts, ADAPTER, `${sid}/${p.id ?? p.call_id ?? i}/${i}`)
    if (node.role === 'user' && !title) title = splitSeed(textOf(p.content)).prompt.split('\n')[0].slice(0, 120) || undefined
    if (!tree?.nodes.has(id)) {
      events.push({ e: 'node', node: { id, parents: prev ? [prev] : [], ts, ...node, source: { adapter: ADAPTER, uri: file, anchor: `line=${i + 1}` } } as Node })
      added++
    }
    prev = id
  })
  if (title && !tree?.meta.title && !tree?.info.title) events.push({ e: 'meta', id: treeId, ts: now, set: { title } })
  store.append(treeId, events)
  return { tree: treeId, added, lines: lines.length - have }
}

type Part = Pick<Node, 'kind' | 'role' | 'actor' | 'content'> & { meta?: Record<string, unknown> }

function toNode(p: any, model?: string): Part | null {
  const codex = { provider: 'openai', agent: 'codex', ...(model ? { model } : {}) }
  switch (p.type) {
    case 'message': {
      const md = textOf(p.content)
      if (!md) return null
      if (p.role === 'assistant') return { kind: 'message', role: 'assistant', actor: codex, content: [{ t: 'text', md }] }
      if (p.role === 'user' && !injected(md)) return { kind: 'message', role: 'user', actor: { provider: 'user' }, content: [{ t: 'text', md }] }
      return { kind: 'message', role: 'system', actor: { provider: 'codex' }, content: [{ t: 'text', md }] }   // developer, or injected
    }
    case 'reasoning': {
      const s = (p.summary ?? []).map((x: any) => x?.text ?? '').filter(Boolean).join('\n\n')
      return s ? { kind: 'message', role: 'assistant', actor: codex, content: [{ t: 'thinking', text: s, provider: 'openai' }] } : null
    }
    case 'function_call': case 'custom_tool_call': case 'local_shell_call':
      return { kind: 'tool_call', role: 'assistant', actor: codex,
        content: [{ t: 'tool_use', name: p.name ?? p.type, input: parseArgs(p.arguments ?? p.input ?? p.action), id: p.call_id ?? p.id }] }
    case 'function_call_output': case 'custom_tool_call_output': {
      const out = typeof p.output === 'string' ? p.output : textOf(p.output) || JSON.stringify(p.output ?? '')
      return { kind: 'tool_result', role: 'tool', actor: codex, content: [{ t: 'tool_result', for: p.call_id, content: [{ t: 'text', md: out } as Block] }] }
    }
    case 'compaction':
      return { kind: 'note', role: 'system', actor: codex, content: [{ t: 'text', md: 'Codex compacted the context (its summary is encrypted).' }], meta: { compact_summary: true } }
    default: return null
  }
}
