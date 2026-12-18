// Claude Code sessions: ~/.claude/projects/<project>/<session>.jsonl (SPEC §1.4).
//
// Each line is an event; message lines (user / assistant) carry uuid + parentUuid, so a session is
// already a DAG. Many other lines (attachments, hook summaries, titles, request logs, …) also sit in
// the uuid chain; they become pass-through links, not nodes. A compact_boundary starts a new chain
// (parentUuid null, logicalParentUuid = the pre-compaction leaf) and is kept as a compaction node.
//
// The file itself is stored verbatim as chunks, so export reproduces it byte for byte. Importing
// again only appends the new lines (safe to run on a live session).
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import type { Block, Event, Kind, Node } from '../types.ts'
import type { Store } from '../store.ts'
import { importId } from '../ulid.ts'

export const FORMAT = 'claude-code-jsonl'
const ADAPTER = 'claude-code'

export const defaultDir = () => join(homedir(), '.claude', 'projects')

/** Every session file under ~/.claude/projects (subagent transcripts included). */
export function sessionFiles(dir = defaultDir()): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      const st = statSync(p)
      if (st.isDirectory()) { if (f !== 'memory') walk(p) }
      else if (f.endsWith('.jsonl')) out.push(p)
    }
  }
  if (existsSync(dir)) walk(dir)
  return out.sort()
}

/** The file is the session: a fork or resume copies earlier lines (sessionId included) into a new
 *  file, and a moved project leaves the same session file under two project folders. So the id is
 *  the file name plus a short hash of its project folder. Subagents sit in <session>/subagents/. */
export function treeIdFor(file: string): string {
  const stem = basename(file, '.jsonl')
  const sub = basename(dirname(file)) === 'subagents'
  const project = sub ? dirname(dirname(dirname(file))) : dirname(file)
  const tag = createHash('sha256').update(basename(project)).digest('hex').slice(0, 6)
  return sub ? `cc_${basename(dirname(dirname(file)))}_${stem}~${tag}` : `cc_${stem}~${tag}`
}

export interface ImportResult { tree: string; added: number; lines: number; skipped?: string }

export function importClaudeCode(store: Store, file: string): ImportResult {
  const buf = readFileSync(file)
  const end = buf.lastIndexOf(0x0a) + 1               // a session being written may end mid-line
  const text = buf.subarray(0, end).toString('utf8')
  const lines = text ? text.slice(0, -1).split('\n') : []
  const objs = lines.map(l => { try { return JSON.parse(l) } catch { return null } })

  const treeId = treeIdFor(file)

  const tree = store.hasTree(treeId) ? store.load(treeId) : null
  const have = tree ? tree.chunks.reduce((s, c) => s + (c.lines ?? 0), 0) : 0
  const events: Event[] = []
  const now = new Date().toISOString()

  if (!tree) {
    const first = objs.find(o => o?.timestamp)?.timestamp ?? now
    events.push({ e: 'tree', tree: { id: treeId, adapter: ADAPTER, uri: file, created: first } })
  }
  if (lines.length < have) {
    return { tree: treeId, added: 0, lines: 0, skipped: `file has ${lines.length} lines, store has ${have}: was it rewritten?` }
  }

  // chunk boundaries: existing chunks, then one new chunk for the new lines
  const chunks = (tree?.chunks ?? []).map(c => ({ ref: c.ref, lines: c.lines ?? 0 }))
  if (lines.length > have) {
    const ref = store.putBlob(lines.slice(have).map(l => l + '\n').join(''))
    events.push({ e: 'chunk', format: FORMAT, ref, lines: lines.length - have, ts: now })
    chunks.push({ ref, lines: lines.length - have })
  }
  const where = (i: number) => {
    let start = 0
    for (const c of chunks) { if (i < start + c.lines) return { ref: c.ref, line: i - start }; start += c.lines }
    throw new Error('line outside chunks')
  }

  // which lines are nodes, and the uuid chain through everything else
  const nodeOf = new Map<string, string>()
  const passParent = new Map<string, string | null>()
  objs.forEach(o => {
    if (!o?.uuid) return
    if (isNodeLine(o)) nodeOf.set(o.uuid, importId(o.timestamp, ADAPTER, o.uuid))
    else passParent.set(o.uuid, o.parentUuid ?? null)
  })
  const resolve = (u: string | null | undefined): string | undefined => {
    for (let hops = 0; u && hops < 100000; hops++) {
      const n = nodeOf.get(u)
      if (n) return n
      u = passParent.get(u)
    }
    return undefined
  }

  const override = apiErrorFix(objs, nodeOf, passParent, parallelToolFix(objs, nodeOf, passParent))
  const lineAt = new Map<string, number>()
  objs.forEach((o, i) => { if (o?.uuid) lineAt.set(o.uuid, i) })
  const parentOf = (o: any, i: number) => {
    const u = override.get(o.uuid)
    if (u) return nodeOf.get(u)
    const p = resolve(o.parentUuid ?? o.logicalParentUuid)
    if (p || o.parentUuid || !o.logicalParentUuid) return p
    // a compaction whose logical parent was never written (in flight when it compacted): the end of
    // the segment it kept, else the last message line before it. (Only a line written before it: the
    // kept segment can end in one written after the compaction, which descends from it: a loop)
    const m = o.compactMetadata
    for (const c of [m?.preservedSegment?.tailUuid, ...[...(m?.preservedMessages?.uuids ?? [])].reverse()]) {
      const r = (lineAt.get(c) ?? Infinity) < i ? resolve(c) : undefined
      if (r) return r
    }
    for (let j = i - 1; j >= 0; j--) if (objs[j]?.uuid && nodeOf.has(objs[j].uuid) && !objs[j].isSidechain) return nodeOf.get(objs[j].uuid)
    return undefined
  }

  let added = 0
  objs.forEach((o, i) => {
    if (!o?.uuid || !nodeOf.has(o.uuid)) return
    const id = nodeOf.get(o.uuid)!
    const old = tree?.nodes.get(id)
    if (old) {
      // imported mid-batch on an earlier run: the fix-up arrives as a parents override
      const p = parentOf(o, i)
      if (p && old.parents[0] !== p) events.push({ e: 'meta', id, ts: now, set: { parents: [p], source_parent: o.parentUuid } })
      // (a compaction a session starts with, as a fork's copy can: it has none; an older import gave it a later line)
      else if (!p && old.parents.length && o.subtype === 'compact_boundary') events.push({ e: 'meta', id, ts: now, set: { parents: [] } })
      return
    }
    const node = toNode(store, o, id, parentOf(o, i), file, where(i))
    if (override.has(o.uuid)) (node.meta ??= {}).source_parent = o.parentUuid
    events.push({ e: 'node', node })
    added++
  })

  // titles: the user's /rename wins over the generated one
  const title = [...objs].reverse().find(o => o?.type === 'custom-title')?.customTitle
    ?? [...objs].reverse().find(o => o?.type === 'ai-title')?.aiTitle
  const current = (tree?.meta.title as string | undefined) ?? tree?.info.title
  // (a title given in prompt-tree stays)
  if (title && title !== current && tree?.meta.title_by !== 'user') events.push({ e: 'meta', id: treeId, ts: now, set: { title } })

  // what linking sessions needs (see links.ts): who this session is, and which agents it spawned
  const cc = sessionFacts(file, objs, nodeOf)
  if (JSON.stringify(cc) !== JSON.stringify(tree?.meta.cc)) events.push({ e: 'meta', id: treeId, ts: now, set: { cc } })

  store.append(treeId, events)
  return { tree: treeId, added, lines: lines.length - have }
}

/** Compactions left without a parent, or in a loop (imported by an older importer, which could not find
 *  a logical parent that was never written, or took one that descends from the compaction): such a
 *  compaction is cut off from the conversation before it, or is in no tree at all. Importing the session again re-links them (the importer's fix-up
 *  path). Returns the files that were re-imported. */
export function repairCompactions(store: Store): string[] {
  const out: string[] = []
  for (const id of store.treeIds()) {
    if (!id.startsWith('cc_')) continue
    const t = store.load(id)
    const first = t.nodes.keys().next().value
    const bad = [...t.nodes.values()].some(n => n.id !== first && n.kind === 'note' && n.role === 'system' && !n.parents.length && n.source?.adapter === ADAPTER) || looped(t) || errorFork(t)
    const file = t.info.uri
    if (bad && file && existsSync(file)) { importClaudeCode(store, file); out.push(file) }
  }
  return out
}

/** Whether a turn sits beside an API error (left at the end of its branch) instead of after it: an
 *  older import's fork (apiErrorFix). */
function errorFork(t: { nodes: Map<string, Node>; children: Map<string, string[]> }): boolean {
  for (const n of t.nodes.values()) {
    if (!n.meta?.synthetic || n.role !== 'assistant' || t.children.get(n.id)?.length) continue
    if ((t.children.get(n.parents[0] ?? '')?.length ?? 0) > 1) return true
  }
  return false
}

/** Whether some nodes are reached from no root: their parents go round in a circle. */
function looped(t: { nodes: Map<string, unknown>; children: Map<string, string[]>; roots: string[] }): boolean {
  const seen = new Set<string>(t.roots), stack = [...t.roots]
  while (stack.length) for (const k of t.children.get(stack.pop()!) ?? []) if (!seen.has(k)) { seen.add(k); stack.push(k) }
  return seen.size < t.nodes.size
}

/**
 * Parallel tool calls. Claude Code writes one API message as a chain of lines (tool_use 1 → tool_use 2)
 * but hangs each tool_result off the line of its own call, and continues from the last result. Plain
 * ancestry of the continuation would then miss result 1, so context ≠ ancestry. Fix: results that
 * are not already ancestors of the message's last line are chained after it, in file order, and
 * whatever continued from any of them continues from the last one. (Calls can also stream one at a
 * time, call 1 → result 1 → call 2, or mix both.) Returns uuid → new parent uuid; the source parent
 * goes to meta.
 */
export function parallelToolFix(objs: any[], nodeOf: Map<string, string>, passParent: Map<string, string | null>): Map<string, string> {
  const resolveU = (u: string | null | undefined): string | undefined => {
    for (let hops = 0; u && hops < 100000; hops++) { if (nodeOf.has(u)) return u; u = passParent.get(u) }
    return undefined
  }
  const lineOf = new Map<string, any>()
  const msgLines = new Map<string, string[]>()          // API message id → its lines, in file order
  for (const o of objs) {
    if (!o?.uuid || !nodeOf.has(o.uuid)) continue
    lineOf.set(o.uuid, o)
    if (o.type === 'assistant' && o.message?.id) (msgLines.get(o.message.id) ?? msgLines.set(o.message.id, []).get(o.message.id)!).push(o.uuid)
  }
  const isResult = (o: any) => o.type === 'user' && Array.isArray(o.message?.content) && o.message.content.length > 0
    && o.message.content.every((b: any) => b?.type === 'tool_result')
  const batches = new Map<string, string[]>()           // message id → its tool results, in file order
  for (const o of objs) {
    if (!o?.uuid || !lineOf.has(o.uuid) || !isResult(o)) continue
    const p = lineOf.get(resolveU(o.parentUuid) ?? '')
    const lines = p?.type === 'assistant' ? msgLines.get(p.message?.id) : undefined
    if (lines && lines.length > 1) (batches.get(p.message.id) ?? batches.set(p.message.id, []).get(p.message.id)!).push(o.uuid)
  }
  const out = new Map<string, string>()
  const lastOfBatch = new Map<string, string>()          // result uuid → the batch's last result
  const ancestors = (u: string) => {
    const seen = new Set<string>()
    for (let x: string | undefined = u; x && !seen.has(x); x = resolveU(lineOf.get(x)?.parentUuid)) seen.add(x)
    return seen
  }
  for (const [mid, all] of batches) {
    // results already on the line into the message's last line (calls streamed one at a time:
    // call 1 → result 1 → call 2) are fine; the ones hanging off to the side get chained after it
    const last = msgLines.get(mid)!.at(-1)!
    const up = ancestors(last)
    // the message's own lines can branch too (call 2 beside result 1): calls go first, then results
    const rs = [...msgLines.get(mid)!.filter(u => !up.has(u)), ...all.filter(r => !up.has(r))]
    if (!rs.length) continue
    const chain = [last, ...rs]
    rs.forEach((r, k) => { if (resolveU(lineOf.get(r).parentUuid) !== chain[k]) out.set(r, chain[k]) })
    for (const r of rs) lastOfBatch.set(r, rs.at(-1)!)
  }
  const inMsg = new Set([...batches.keys()].flatMap(m => msgLines.get(m)!))
  for (const [u, o] of lineOf) {
    if (lastOfBatch.has(u) || inMsg.has(u)) continue
    const p = resolveU(o.parentUuid ?? o.logicalParentUuid)
    const last = p ? lastOfBatch.get(p) : undefined
    if (last && last !== p) out.set(u, last)
  }
  return out
}

/**
 * An API error ("API Error: … your computer went to sleep"): Claude Code writes it as a synthetic
 * assistant line, but the next turn it sends leaves it out, so that turn hangs from the line before the
 * error: a fork nobody made. Such a turn continues from the error instead (as do several errors in a
 * row), so the chat stays one line; a turn from a line with something else after it stays a fork.
 */
export function apiErrorFix(objs: any[], nodeOf: Map<string, string>, passParent: Map<string, string | null>, out: Map<string, string>): Map<string, string> {
  const resolveU = (u: string | null | undefined): string | undefined => {
    for (let hops = 0; u && hops < 100000; hops++) { if (nodeOf.has(u)) return u; u = passParent.get(u) }
    return undefined
  }
  const lastKid = new Map<string, any>()                // node uuid → its latest child so far
  const hasKid = new Set<string>()
  for (const o of objs) {
    if (!o?.uuid || !nodeOf.has(o.uuid)) continue
    let p = out.get(o.uuid) ?? resolveU(o.parentUuid ?? o.logicalParentUuid)
    const k = p ? lastKid.get(p) : undefined
    if (p && k?.isApiErrorMessage && !hasKid.has(k.uuid) && !o.isSidechain && o.type !== 'system') { p = k.uuid; out.set(o.uuid, k.uuid) }
    if (p) { lastKid.set(p, o); hasKid.add(p) }
  }
  return out
}

export interface SessionFacts {
  stem: string                        // file name: the session's own id
  subagent?: string                   // agent id, for <session>/subagents/agent-<id>.jsonl
  parent_session?: string             // for a subagent: the session folder it sits in
  entrypoint?: string                 // cli, claude-desktop, claude-vscode, sdk-cli (claude -p), sdk-py, …
  cwd?: string
  root_sessions: Record<string, string>   // root line uuid → its sessionId (a fork's copied root keeps the original's)
  agents: Record<string, string>      // spawned agent id → node id of the tool call that started it
}

function sessionFacts(file: string, objs: any[], nodeOf: Map<string, string>): SessionFacts {
  const stem = basename(file, '.jsonl')
  const sub = basename(dirname(file)) === 'subagents'
  const first = objs.find(o => o?.entrypoint || o?.cwd)
  const root_sessions: Record<string, string> = {}
  const toolLine = new Map<string, string>()            // tool_use id → line uuid
  const agents: Record<string, string> = {}
  for (const o of objs) {
    if (!o?.uuid) continue
    if (nodeOf.has(o.uuid) && !o.parentUuid && !o.logicalParentUuid && o.sessionId) root_sessions[o.uuid] = o.sessionId
    const c = o.message?.content
    if (!Array.isArray(c)) continue
    for (const b of c) if (b?.type === 'tool_use') toolLine.set(b.id, o.uuid)
    const id = o.toolUseResult?.agentId
    const tu = c.find((b: any) => b?.type === 'tool_result')?.tool_use_id
    const call = tu && toolLine.get(tu)
    if (id && call && nodeOf.has(call)) agents[id] = nodeOf.get(call)!
  }
  return {
    stem, ...(sub ? { subagent: stem.replace(/^agent-/, ''), parent_session: basename(dirname(dirname(file))) } : {}),
    ...(first?.entrypoint ? { entrypoint: first.entrypoint } : {}), ...(first?.cwd ? { cwd: first.cwd } : {}),
    root_sessions, agents,
  }
}

function isNodeLine(o: any): boolean {
  if (o.type === 'user' || o.type === 'assistant') return !!o.message
  return o.type === 'system' && o.subtype === 'compact_boundary'
}

function toNode(store: Store, o: any, id: string, parent: string | undefined, file: string, at: { ref: string; line: number }): Node {
  const node: Node = {
    id, parents: parent ? [parent] : [], ts: o.timestamp, kind: 'message', content: [],
    raw: { format: FORMAT, ref: at.ref, line: at.line },
    source: { adapter: ADAPTER, uri: file, anchor: o.uuid },
  }
  const meta: Record<string, unknown> = {}
  if (o.type === 'system') {                       // compact_boundary
    node.kind = 'note'
    node.role = 'system'
    node.content = [{ t: 'text', md: o.content ?? 'Conversation compacted' }]
    meta.context_transform = { type: 'compact', changes: ['earlier turns replaced by the summary that follows'] }
  } else {
    const m = o.message
    node.role = m.role === 'assistant' ? 'assistant' : 'user'
    node.content = blocks(store, m.content)
    node.kind = kindOf(node.content)
    if (node.role === 'assistant') node.actor = { provider: 'anthropic', model: m.model, agent: 'claude-code' }
    if (m.id) meta.message_id = m.id             // one API message is split over several lines
    if (o.isMeta) meta.is_meta = true
    if (o.isCompactSummary) meta.compact_summary = true
    if (m.model === '<synthetic>') meta.synthetic = true
  }
  if (o.isSidechain) meta.sidechain = true
  if (o.cwd) meta.cwd = o.cwd
  if (o.gitBranch) meta.git_branch = o.gitBranch
  if (Object.keys(meta).length) node.meta = meta
  return node
}

function kindOf(bs: Block[]): Kind {
  if (bs.length && bs.every(b => b.t === 'tool_use' || b.t === 'thinking') && bs.some(b => b.t === 'tool_use')) return 'tool_call'
  if (bs.length && bs.every(b => b.t === 'tool_result')) return 'tool_result'
  return 'message'
}

/** Anthropic content blocks → canonical blocks. Unknown blocks are kept as JSON text, never dropped. */
export function blocks(store: Store, content: unknown): Block[] {
  if (content == null) return []
  if (typeof content === 'string') return [{ t: 'text', md: content }]
  if (!Array.isArray(content)) return [{ t: 'text', md: '```json\n' + JSON.stringify(content) + '\n```' }]
  const out: Block[] = []
  for (const b of content as any[]) {
    switch (b?.type) {
      case 'text': out.push({ t: 'text', md: b.text ?? '' }); break
      case 'thinking': out.push({ t: 'thinking', text: b.thinking, provider: 'anthropic' }); break
      case 'redacted_thinking': out.push({ t: 'thinking', redacted: true, provider: 'anthropic' }); break
      case 'tool_use': case 'server_tool_use':
        out.push({ t: 'tool_use', name: b.name, input: b.input, id: b.id }); break
      case 'tool_result':
        out.push({ t: 'tool_result', for: b.tool_use_id, content: blocks(store, b.content), ...(b.is_error ? { is_error: true } : {}) }); break
      case 'image':
        if (b.source?.type === 'base64') out.push({ t: 'image', blob: store.putBlob(Buffer.from(b.source.data, 'base64')), mime: b.source.media_type })
        else out.push({ t: 'text', md: `![image](${b.source?.url ?? ''})` })
        break
      case 'document':
        if (b.source?.type === 'base64') out.push({ t: 'file', blob: store.putBlob(Buffer.from(b.source.data, 'base64')), name: b.title ?? 'document', mime: b.source.media_type })
        else out.push({ t: 'text', md: b.source?.data ?? JSON.stringify(b.source) })
        break
      default: out.push({ t: 'text', md: '```json\n' + JSON.stringify(b) + '\n```' })
    }
  }
  return out
}
