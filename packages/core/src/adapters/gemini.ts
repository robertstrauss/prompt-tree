// Gemini CLI sessions (SPEC §1.4): ~/.gemini/tmp/<project>/chats/session-*.json(l), one session per
// file. Older CLIs name the project folder by a hash and rewrite a whole JSON file as it grows; newer
// ones name it after the folder (whose path is in `.project_root`) and append JSON lines: a header,
// then messages, `$set` of header fields and `$patch` of earlier messages by id. `messages` are in order: `user` prompts, `gemini` replies (with
// their `thoughts` and the `toolCalls` run while writing them), `info` and `error` notes. Each becomes
// a node chained after the one before; a tool call is a call node and a result node. Re-importing adds
// only messages not seen yet (by their ids). The project hash is the sha256 of the folder Gemini ran
// in: the folder is known when a run started here, or when it matches a folder of another session.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Block, Event, Node } from '../types.ts'
import type { Store } from '../store.ts'
import { importId } from '../ulid.ts'
import { splitSeed } from '../turns.ts'

const ADAPTER = 'gemini'
export const defaultDir = () => join(process.env.GEMINI_HOME ?? join(homedir(), '.gemini'), 'tmp')
export const projectHash = (dir: string) => createHash('sha256').update(dir).digest('hex')
export const chatsDir = (cwd: string) => join(defaultDir(), projectHash(cwd), 'chats')
/** Folders a session may have run in (other sessions', workspaces): a session's folder is the one whose hash it names. */
const dirs = new Map<string, string>()
export const knowDirs = (ds: Iterable<string>) => { for (const d of ds) if (d && !dirs.has(projectHash(d))) dirs.set(projectHash(d), d) }

/** Every session file, oldest first. */
export function sessionFiles(dir = defaultDir()): string[] {
  const out: string[] = []
  let ps: string[] = []
  try { ps = readdirSync(dir) } catch { return out }
  for (const p of ps) {
    const c = join(dir, p, 'chats')
    let fs: string[] = []
    try { fs = readdirSync(c) } catch { continue }
    for (const f of fs) if (/^session-.*\.jsonl?$/.test(f)) out.push(join(c, f))
  }
  return out.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
}

export interface ImportResult { tree: string; added: number; lines: number; skipped?: string }
export const treeIdOf = (sessionId: string) => `gm_${sessionId}`

/** `cwd`: the folder it ran in, when known (a run started here). */
export function importGemini(store: Store, file: string, cwd?: string): ImportResult {
  const d = readSession(file)
  if (!d) return { tree: '', added: 0, lines: 0, skipped: 'not readable (mid-write?)' }
  const sid: string | undefined = d?.sessionId
  if (!sid || !Array.isArray(d.messages)) return { tree: '', added: 0, lines: 0, skipped: 'not a Gemini session' }
  const treeId = treeIdOf(sid)
  const tree = store.hasTree(treeId) ? store.load(treeId) : null
  const now = new Date().toISOString()
  const events: Event[] = []
  if (!tree) events.push({ e: 'tree', tree: { id: treeId, adapter: ADAPTER, uri: file, created: d.startTime ?? now } })
  const set: Record<string, unknown> = {}
  cwd ??= projectRoot(file) ?? dirs.get(d.projectHash)
  if (cwd && tree?.meta.cwd !== cwd) set.cwd = cwd
  if (JSON.stringify(tree?.meta.gemini) !== JSON.stringify({ session: sid, project: d.projectHash }))
    set.gemini = { session: sid, project: d.projectHash }
  if (Object.keys(set).length) events.push({ e: 'meta', id: treeId, ts: now, set })

  let prev: string | undefined, added = 0, title: string | undefined
  const push = (key: string, ts: string, part: Part, anchor: string) => {
    const id = importId(ts, ADAPTER, `${sid}/${key}`)
    if (!tree?.nodes.has(id)) {
      events.push({ e: 'node', node: { id, parents: prev ? [prev] : [], ts, ...part, source: { adapter: ADAPTER, uri: file, anchor } } as Node })
      added++
    }
    prev = id
  }
  for (const m of d.messages) {
    const ts: string = m.timestamp ?? now, text = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((c: any) => c?.text ?? '').join('') : ''
    const gem = { provider: 'google', agent: 'gemini', ...(m.model ? { model: m.model } : {}) }
    if (m.type === 'user' && /^\s*<session_context>/.test(text)) continue          // the CLI's own setup, not a prompt
    if (m.type === 'user') {
      if (!text.trim()) continue
      title ??= splitSeed(text).prompt.split('\n')[0].slice(0, 120) || undefined
      push(m.id, ts, { kind: 'message', role: 'user', actor: { provider: 'user' }, content: [{ t: 'text', md: text }] }, `msg=${m.id}`)
    } else if (m.type === 'gemini') {
      const thought = (m.thoughts ?? []).map((t: any) => [t.subject && `**${t.subject}**`, t.description].filter(Boolean).join('\n')).filter(Boolean).join('\n\n')
      const content: Block[] = [...(thought ? [{ t: 'thinking' as const, text: thought, provider: 'google' }] : []), ...(text.trim() ? [{ t: 'text' as const, md: text }] : [])]
      if (content.length) push(m.id, ts, { kind: 'message', role: 'assistant', actor: gem, content }, `msg=${m.id}`)
      for (const c of m.toolCalls ?? []) {
        const cts = c.timestamp ?? ts
        push(`${m.id}/${c.id}`, cts, { kind: 'tool_call', role: 'assistant', actor: gem, content: [{ t: 'tool_use', name: c.name, input: c.args, id: c.id }] }, `msg=${m.id}`)
        const out = resultText(c)
        push(`${m.id}/${c.id}/r`, cts, { kind: 'tool_result', role: 'tool', actor: gem,
          content: [{ t: 'tool_result', for: c.id, ...(c.status === 'error' ? { is_error: true } : {}), content: [{ t: 'text', md: out }] }] }, `msg=${m.id}`)
      }
    } else if ((m.type === 'info' || m.type === 'error') && text.trim()) {
      push(m.id, ts, { kind: 'note', role: 'system', actor: { provider: 'gemini' }, content: [{ t: 'text', md: text }] }, `msg=${m.id}`)
    }
  }
  if (title && !tree?.meta.title && !tree?.info.title) events.push({ e: 'meta', id: treeId, ts: now, set: { title } })
  store.append(treeId, events)
  return { tree: treeId, added, lines: added }
}

type Part = Pick<Node, 'kind' | 'role' | 'actor' | 'content'>

/** A session file of either kind, as one object `{sessionId, projectHash, startTime, messages}`. */
export function readSession(file: string): any | null {
  let text: string
  try { text = readFileSync(file, 'utf8') } catch { return null }
  if (!file.endsWith('.jsonl')) { try { return JSON.parse(text) } catch { return null } }
  let head: any = null
  const msgs: any[] = [], byId = new Map<string, any>()
  for (const l of text.slice(0, text.lastIndexOf('\n') + 1).split('\n')) {
    if (!l.trim()) continue
    let o: any
    try { o = JSON.parse(l) } catch { continue }
    if (o.$set) { if (head) Object.assign(head, o.$set) }
    else if (o.$patch) { for (const u of o.$patch.updates ?? []) { const m = byId.get(u.id); if (m) Object.assign(m, u) } }
    else if (o.sessionId && !o.type) head = { ...o }
    else if (o.id) { const m = byId.get(o.id); if (m) Object.assign(m, o); else { byId.set(o.id, o); msgs.push(o) } }
  }
  return head ? { ...head, messages: msgs } : null
}

/** The folder a session ran in, where the CLI wrote it next to its chats. */
const projectRoot = (file: string) => { try { return readFileSync(join(file, '..', '..', '.project_root'), 'utf8').trim() || undefined } catch { return undefined } }

/** The file of a session, by its id (newer CLIs name it after the id's first 8 characters). */
export function sessionFile(id: string): string | undefined {
  const short = id.slice(0, 8)
  return sessionFiles().reverse().find(f => f.includes(short) && readSession(f)?.sessionId === id)
    ?? sessionFiles().reverse().find(f => readSession(f)?.sessionId === id)
}

function resultText(c: any): string {
  if (typeof c.resultDisplay === 'string' && c.resultDisplay) return c.resultDisplay
  const r = c.result
  const parts = Array.isArray(r) ? r : r ? [r] : []
  const out = parts.map((p: any) => p?.functionResponse?.response?.output ?? p?.functionResponse?.response?.error ?? (typeof p === 'string' ? p : '')).filter(Boolean)
  return out.length ? out.join('\n') : JSON.stringify(r ?? '').slice(0, 20_000)
}

/** The session file Gemini wrote for a run started in `cwd` after `since` (ms), newest first. */
export function newestSession(cwd: string, since: number): string | undefined {
  return sessionFiles().filter(f => f.startsWith(chatsDir(cwd)) || projectRoot(f) === cwd)
    .filter(f => statSync(f).mtimeMs >= since - 1000).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
}
