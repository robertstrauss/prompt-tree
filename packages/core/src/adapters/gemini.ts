// Gemini CLI sessions (SPEC §1.4): ~/.gemini/tmp/<project hash>/chats/session-*.json, one session per
// file, rewritten whole as it grows. `messages` are in order: `user` prompts, `gemini` replies (with
// their `thoughts` and the `toolCalls` run while writing them), `info` and `error` notes. Each becomes
// a node chained after the one before; a tool call is a call node and a result node. Re-importing adds
// only messages not seen yet (by their ids). The project hash is the sha256 of the folder Gemini ran
// in: the folder is known when a run started here, or when it matches a folder of another session.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Block, Event, Node } from '../types.ts'
import type { Store } from '../store.ts'
import { importId } from '../ulid.ts'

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
    for (const f of fs) if (/^session-.*\.json$/.test(f)) out.push(join(c, f))
  }
  return out.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
}

export interface ImportResult { tree: string; added: number; lines: number; skipped?: string }
export const treeIdOf = (sessionId: string) => `gm_${sessionId}`

/** `cwd`: the folder it ran in, when known (a run started here). */
export function importGemini(store: Store, file: string, cwd?: string): ImportResult {
  let d: any
  try { d = JSON.parse(readFileSync(file, 'utf8')) } catch { return { tree: '', added: 0, lines: 0, skipped: 'not readable (mid-write?)' } }
  const sid: string | undefined = d?.sessionId
  if (!sid || !Array.isArray(d.messages)) return { tree: '', added: 0, lines: 0, skipped: 'not a Gemini session' }
  const treeId = treeIdOf(sid)
  const tree = store.hasTree(treeId) ? store.load(treeId) : null
  const now = new Date().toISOString()
  const events: Event[] = []
  if (!tree) events.push({ e: 'tree', tree: { id: treeId, adapter: ADAPTER, uri: file, created: d.startTime ?? now } })
  const set: Record<string, unknown> = {}
  cwd ??= dirs.get(d.projectHash)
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
    const ts: string = m.timestamp ?? now, text = typeof m.content === 'string' ? m.content : ''
    const gem = { provider: 'google', agent: 'gemini', ...(m.model ? { model: m.model } : {}) }
    if (m.type === 'user') {
      if (!text.trim()) continue
      title ??= text.split('\n')[0].slice(0, 120)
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

function resultText(c: any): string {
  if (typeof c.resultDisplay === 'string' && c.resultDisplay) return c.resultDisplay
  const r = c.result
  const parts = Array.isArray(r) ? r : r ? [r] : []
  const out = parts.map((p: any) => p?.functionResponse?.response?.output ?? p?.functionResponse?.response?.error ?? (typeof p === 'string' ? p : '')).filter(Boolean)
  return out.length ? out.join('\n') : JSON.stringify(r ?? '').slice(0, 20_000)
}

/** The session file Gemini wrote for a run started in `cwd` after `since` (ms), newest first. */
export function newestSession(cwd: string, since: number): string | undefined {
  const dir = chatsDir(cwd)
  if (!existsSync(dir)) return undefined
  return readdirSync(dir).filter(f => /^session-.*\.json$/.test(f)).map(f => join(dir, f))
    .filter(f => statSync(f).mtimeMs >= since - 1000).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
}
