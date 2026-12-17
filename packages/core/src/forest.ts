// The whole store as one graph of turns, for the canvas.
//
// 1. Trees that share nodes are one conversation. A fork or resume copies its original's lines into a
//    new file, and a moved project leaves the same file under two project folders; node ids are
//    deterministic, so the copies are the same nodes. Such trees merge into one column, and a fork
//    shows as a branch where it diverged.
// 2. Sessions another agent started hang off the turn that started them (drawn dashed):
//    - subagents: the Agent tool's result names the agent id, which is the subagent file's name;
//    - headless `claude -p` runs: a shell tool call whose command contains the run's prompt
//      ('cli'), or failing that, the shortest tool call running when the session began ('cli?').
import type { Node, NodeId } from './types.ts'
import type { Tree } from './store.ts'
import type { SessionFacts } from './adapters/claudeCode.ts'
import { splitSeed, turnIndex, type Turn } from './turns.ts'
import { sourceOf } from './sources.ts'

export interface GraphTurn extends Turn {
  group: string        // the merged conversation (its primary tree's id); `id` = `${group}/${first}`
  /** The name given to the fork this turn starts (the side lists' rename), if any. */
  name?: string
  check?: boolean      // the first turn of an automated check's session (GraphTree.check)
}

export interface GraphTree {
  id: string; title: string | null; adapter?: string; merged: string[]; spawned_by?: string
  agent?: boolean      // started by another agent (a subagent or a headless run), linked or not
  /** An automated check another agent ran, not work: Codex's guardian reviewing an action before it is
   *  approved, a safety or permission review. Hidden unless "Show automated checks" is on. */
  check?: boolean
  cwd?: string         // the working directory the session had workspace access to
  moved_from?: string  // the folder it recorded, when that was moved (cwd is where it is now)
  archived?: boolean   // put away from the list (shown again with "Show archived")
  doc?: boolean        // a document (a PDF's pages, or a note written in documents mode), not a chat
  docKind?: 'pdf' | 'md' | 'code'   // which: a PDF, a markdown note(book), a script or other text file
  mode?: 'shell' | 'editor'          // a chat of commands run here, or of notes written in the editor (no agent in it)
  by?: 'claude' | 'codex' | 'gemini' // the agent its newest reply is from (for a chat this app runs, any agent)
  family?: ModelFamily               // who made the model of its newest reply (its icon), whatever ran it
  pages?: number                     // widgets and artifacts it made (listed under it in the file list)
  /** Its forks merged into it (sessions copied from it and continued): each one's own name, if it has one. */
  forks?: { id: string; title: string | null }[]
}

export type ModelFamily = 'anthropic' | 'openai' | 'google' | 'meta' | 'mistral' | 'qwen' | 'deepseek' | 'xai'
/** The maker of a model, from its name (and the provider, when the name says nothing). */
export function familyOf(model?: string, provider?: string): ModelFamily | undefined {
  const m = (model ?? '').toLowerCase().replace(/^[a-z]+\//, '')
  if (/claude|opus|sonnet|haiku|fable/.test(m)) return 'anthropic'
  if (/^(gpt|o\d|chatgpt|codex|davinci)|gpt-oss/.test(m)) return 'openai'
  if (/gemini|gemma/.test(m)) return 'google'
  if (/llama/.test(m)) return 'meta'
  if (/mistral|mixtral|codestral|ministral|magistral|devstral/.test(m)) return 'mistral'
  if (/qwen|qwq/.test(m)) return 'qwen'
  if (/deepseek/.test(m)) return 'deepseek'
  if (/grok/.test(m)) return 'xai'
  const p = (provider ?? '').toLowerCase()
  return p === 'anthropic' ? 'anthropic' : p === 'openai' ? 'openai' : p === 'google' ? 'google' : undefined
}

function familyOfTree(t: Tree): ModelFamily | undefined {
  let last: { ts: string; actor?: { provider?: string; agent?: string; model?: string } } | undefined
  for (const n of t.nodes.values()) if (n.role === 'assistant' && (!last || n.ts >= last.ts)) last = n
  const a = last?.actor
  if (!a) return undefined
  return familyOf(a.model, a.provider) ?? (a.agent === 'codex' ? 'openai' : a.agent === 'gemini' ? 'google' : a.agent === 'claude-code' ? 'anthropic' : undefined)
}

/** The agent of a tree's newest reply. */
function byOf(t: Tree): GraphTree['by'] {
  let last: { ts: string; actor?: { provider?: string; agent?: string } } | undefined
  for (const n of t.nodes.values()) if (n.role === 'assistant' && (!last || n.ts >= last.ts)) last = n
  const a = last?.actor
  if (!a) return undefined
  if (a.agent === 'codex') return 'codex'
  if (a.agent === 'gemini' || a.provider === 'google') return 'gemini'
  if (a.agent === 'claude-code' || a.provider === 'anthropic') return 'claude'
  return undefined
}

/** A chat with no agent in it: only commands run here (a shell), or only notes written here (an editor). */
function modeOf(t: Tree): 'shell' | 'editor' | undefined {
  let shell = 0, editor = 0
  for (const n of t.nodes.values()) {
    const a = n.actor?.agent
    if (a === 'shell') shell++
    else if (a === 'editor') editor++
    else if (n.role === 'assistant' || (n.actor?.provider && n.actor.provider !== 'user')) return undefined
  }
  return shell ? 'shell' : editor ? 'editor' : undefined
}

export interface Graph {
  trees: GraphTree[]
  turns: GraphTurn[]
  /** The turn holding a node of a tree (not serialized: JSON drops functions). */
  turnAt: (tree: string, node: NodeId) => string | undefined
  /** The whole conversation a tree belongs to: its trees merged (not serialized). */
  conversation: (tree: string) => Tree | undefined
}

export function graph(trees: Tree[]): Graph {
  trees = trees.filter(t => !t.meta.removed)                 // deleted from the list (its files in the Trash)
  const facts = (t: Tree) => t.meta.cc as SessionFacts | undefined

  // ---- 1. components of trees sharing nodes --------------------------------------------------
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x)!)!); x = parent.get(x)! }
    return x
  }
  for (const t of trees) parent.set(t.info.id, t.info.id)
  const firstTree = new Map<NodeId, string>()
  for (const t of trees) for (const id of t.nodes.keys()) {
    const o = firstTree.get(id)
    if (o === undefined) firstTree.set(id, t.info.id)
    else if (find(o) !== find(t.info.id)) parent.set(find(t.info.id), find(o))
  }
  // ---- 1b. sessions that take part in one chat (thread.ts): a prompt that says which node it follows
  // hangs from that node, whichever agent's session that is in; the trees are one conversation
  const over = new Map<NodeId, NodeId>(), drop = new Set<NodeId>(), guests = new Set<string>()
  const gone = new Map<NodeId, NodeId[]>()
  for (const t of trees) if (t.gone) for (const [k, v] of t.gone) gone.set(k, v)
  const here = (id: NodeId | undefined) => { for (let k = 0; id && !firstTree.has(id) && k < 1000; k++) id = gone.get(id)?.[0]; return id && firstTree.has(id) ? id : undefined }
  const byId = new Map(trees.map(t => [t.info.id, t]))
  const joins = trees.flatMap(t => joinsOf(t).map(j => ({ t, ...j }))).sort((a, b) => +!!a.moved - +!!b.moved)
  for (const { t, ...j } of joins) {
    const ref = here(j.ref)
    if (!ref || ref === j.node) continue
    const x = t.nodes.get(j.node)!, host = byId.get(firstTree.get(ref)!)!, at = host.nodes.get(ref)!
    if (at.ts > x.ts && !j.moved) continue                     // (it can't follow what came after it, unless that was put in before it)
    // what its agent put in before the prompt (its own setup: not shown) goes; a compaction made
    // since on the way to the prompt stays, above it
    let top = x
    for (let p = t.nodes.get(x.parents[0] ?? ''); p; p = t.nodes.get(p.parents[0] ?? '')) {
      if (p.kind === 'note' || p.meta?.compact_summary) { if (p.ts <= at.ts) break; over.set(top.id, p.id); top = p }
      else if (p.role === 'system' || p.meta?.is_meta) drop.add(p.id)
      else break
    }
    over.set(top.id, ref)
    const above = (n: Node): Node | undefined => { let p = t.nodes.get(n.parents[0] ?? ''); while (p && drop.has(p.id)) p = t.nodes.get(p.parents[0] ?? ''); return p }
    if (!above(top)) guests.add(t.info.id)
    if (find(t.info.id) !== find(host.info.id)) parent.set(find(t.info.id), find(host.info.id))
  }
  const comps = new Map<string, Tree[]>()
  for (const t of trees) {
    const r = find(t.info.id)
    ;(comps.get(r) ?? comps.set(r, []).get(r)!).push(t)
  }

  // primary: the tree whose root line belongs to its own session (a fork's copied root does not);
  // then the bigger one (a moved project's later copy), then by id
  const original = (t: Tree) => {
    const f = facts(t)
    return f ? Object.values(f.root_sessions ?? {}).some(s => s === f.stem) || !!f.subagent : true
  }
  const out: GraphTurn[] = []
  const gtrees: GraphTree[] = []
  const nodeTurn = new Map<string, Map<NodeId, string>>()      // group → node → turn id
  const groupOf = new Map<string, string>()                       // tree id → group
  const mergedOf = new Map<string, Tree>()                        // group → merged tree

  for (const members of comps.values()) {
    const guest = (t: Tree) => guests.has(t.info.id)          // (joined the chat later: it is not the chat's own)
    members.sort((a, b) => +guest(a) - +guest(b) || +original(b) - +original(a) || b.nodes.size - a.nodes.size || (a.info.id < b.info.id ? -1 : 1))
    const primary = members[0]
    const joined = members.some(m => joinsOf(m).length > 0)
    const merged = members.length === 1 && !joined ? primary : mergeTrees(members, over, drop)
    mergedOf.set(primary.info.id, merged)
    const { turns: every, turnOf } = turnIndex(merged)
    const off = goneTurns(every, members)
    const turns = off.size ? every.filter(t => !off.has(t.id)) : every
    if (off.size) for (const [n, t] of turnOf) if (off.has(t)) turnOf.delete(n)
    const src = new Map<NodeId, string>()
    for (const m of [...members].reverse()) for (const id of m.nodes.keys()) src.set(id, m.info.id)   // primary wins
    // a fork's name (renamed in the side lists): kept on the chat as `title:<its first node>`
    const nameOf = (first: string) => members.map(m => m.meta[`title:${first}`]).find((x): x is string => typeof x === 'string')
    for (const t of turns) {
      const name = nameOf(t.first)
      out.push({ ...t, tree: src.get(t.last) ?? primary.info.id, group: primary.info.id, ...(name ? { name } : {}) })
    }
    nodeTurn.set(primary.info.id, turnOf)
    for (const m of members) groupOf.set(m.info.id, primary.info.id)
    // its own name; else one a fork was given automatically (a name the user gave a fork is the fork's)
    const own = (m: Tree) => (m.meta.title as string | undefined) ?? m.info.title
    const title = own(primary) ?? members.slice(1).filter(m => m.meta.title_by !== 'user' && !guest(m)).map(own).find(Boolean) ?? null
    const pf = facts(primary)
    // commands or notes an agent answered later: a chat with that agent
    const self = modeOf(primary) && !modeOf(merged) ? merged : primary
    gtrees.push({ id: primary.info.id, title, adapter: primary.info.adapter, merged: members.slice(1).map(m => m.info.id),
                  ...(members.length > 1 ? { forks: members.slice(1).map(m => ({ id: m.info.id, title: m.meta.title_by === 'user' ? (m.meta.title as string) : null })) } : {}),
                  ...(pf?.cwd ?? primary.meta.cwd ? { cwd: (pf?.cwd ?? primary.meta.cwd) as string } : {}),
                  ...(sourceOf(primary.info.adapter)?.kind === 'doc' || primary.meta.doc ? { doc: true, docKind: sourceOf(primary.info.adapter)?.docKind ?? 'md' } : {}),
                  // (a headless session this app started is the user's own chat, not another agent's)
                  ...(pf && (pf.subagent || (pf.entrypoint?.startsWith('sdk') && !primary.meta.started_here)) || codexOf(primary)?.parent ? { agent: true } : {}),
                  ...(isCheck(primary) ? { check: true } : {}),
                  ...(modeOf(self) ? { mode: modeOf(self) } : {}),
                  ...(byOf(self) ? { by: byOf(self) } : {}),
                  ...(familyOfTree(self) ? { family: familyOfTree(self) } : {}),
                  ...((n => (n ? { pages: n } : {}))(turns.reduce((k, t) => k + t.visuals.filter(v => v.k === 'widget').length, 0))),
                  ...(members.some(m => m.meta.archived) ? { archived: true } : {}) })
  }

  // ---- 2. spawned sessions -----------------------------------------------------------------
  const byTurn = new Map(out.map(t => [t.id, t]))
  const rootTurn = new Map<string, GraphTurn>()                     // group → its first root turn
  for (const t of out) if (!t.parent && (!rootTurn.get(t.group) || t.ts < rootTurn.get(t.group)!.ts)) rootTurn.set(t.group, t)
  const turnAt = (treeId: string, node: NodeId) => {
    const g = groupOf.get(treeId)
    return g ? nodeTurn.get(g)?.get(node) : undefined
  }

  // shell tool calls, and when they ended, to match headless runs against
  interface Call { tree: string; node: NodeId; ts: number; end: number; cmd: string }
  const calls: Call[] = []
  for (const t of trees) {
    const ended = new Map<string, number>()
    for (const n of t.nodes.values()) for (const b of n.content) if (b.t === 'tool_result') ended.set(b.for, Date.parse(n.ts))
    for (const n of t.nodes.values()) for (const b of n.content) {
      if (b.t !== 'tool_use') continue
      const input = b.input as Record<string, unknown> | null
      const cmd = input && typeof input === 'object' && typeof input.command === 'string' ? input.command : ''
      if (!cmd) continue
      const ts = Date.parse(n.ts)
      calls.push({ tree: t.info.id, node: n.id, ts, end: ended.get(b.id) ?? ts + 10 * 60_000, cmd })
    }
  }
  const norm = (s: string) => s.replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim()
  const shortest = (cs: Call[]) => [...cs].sort((a, b) => (a.end - a.ts) - (b.end - b.ts))[0]

  const spawnedBy = new Map<string, string>()                     // group → its parent turn
  // Codex sub-sessions: their parent thread, at the node that was latest when they began
  const nodesByTs = new Map<string, { id: NodeId; ts: string }[]>()
  for (const t of trees) {
    const cx = codexOf(t), g = groupOf.get(t.info.id)!
    if (!cx?.parent || g !== t.info.id) continue
    const root = rootTurn.get(g), p = trees.find(o => o.info.id === `cx_${cx.parent}`)
    if (!root || !p) continue
    const start = cx.started ?? root.ts
    let ns = nodesByTs.get(p.info.id)
    if (!ns) nodesByTs.set(p.info.id, ns = [...p.nodes.values()].map(n => ({ id: n.id, ts: n.ts })).sort((a, b) => (a.ts < b.ts ? -1 : 1)))
    const at = ns.filter(n => n.ts <= start).at(-1) ?? ns[0]
    const link = at && turnAt(p.info.id, at.id)
    if (link && byTurn.has(link) && link !== root.id) { root.parent = link; root.spawn = 'agent'; spawnedBy.set(g, link) }
  }
  for (const t of trees) {
    const f = facts(t), g = groupOf.get(t.info.id)!
    const seeded = t.meta.seeded_from as { tree: string; node: NodeId } | undefined
    if ((!f && !seeded) || g !== t.info.id) continue               // a group's primary tree speaks for it
    const root = rootTurn.get(g)
    if (!root) continue
    let link: string | undefined, how: GraphTurn['spawn']
    if (seeded) { link = turnAt(seeded.tree, seeded.node); how = 'seed' }   // started here from another chat or a document (any agent)
    else if (!f) continue
    else if (f.subagent) {
      for (const o of trees) {
        const at = (o.meta.cc as SessionFacts | undefined)?.agents?.[f.subagent]
        if (!at || groupOf.get(o.info.id) === g) continue
        link = turnAt(o.info.id, at); how = 'agent'
        if (facts(o)?.stem === f.parent_session) break               // prefer the session it is filed under
      }
    } else if (f.entrypoint?.startsWith('sdk') && !t.meta.started_here) {
      const start = Date.parse(root.ts)
      const firstUser = [...t.nodes.values()].filter(n => n.role === 'user').sort((a, b) => (a.ts < b.ts ? -1 : 1))[0]
      const prompt = norm(firstUser ? textOf(firstUser) : '').slice(0, 60)
      const live = calls.filter(c => groupOf.get(c.tree) !== g && c.ts <= start + 2000 && start <= c.end + 2000)
      const exact = prompt.length >= 8 ? live.filter(c => norm(c.cmd).includes(prompt)) : []
      // without the prompt in the command, only a call that plausibly runs an agent: claude itself, or tests/tools that do
      const c = shortest(exact) ?? shortest(live.filter(c => /\bclaude\b|pytest|vybe|jupyter|npm (run )?test|node --test/.test(c.cmd)))
      if (c) { link = turnAt(c.tree, c.node); how = exact.length ? 'cli' : 'cli?' }
    }
    if (link && byTurn.has(link) && link !== root.id) {
      root.parent = link
      root.spawn = how
      spawnedBy.set(g, link)
    }
  }

  // a spawn link must not close a loop (A started B started … A)
  for (const t of out) {
    if (!t.spawn) continue
    const seen = new Set<string>()
    for (let x: GraphTurn | undefined = t; x; x = x.parent ? byTurn.get(x.parent) : undefined) {
      if (seen.has(x.id)) { t.parent = null; t.spawn = undefined; spawnedBy.delete(t.group); break }
      seen.add(x.id)
    }
  }
  for (const gt of gtrees) if (spawnedBy.has(gt.id)) gt.spawned_by = spawnedBy.get(gt.id)
  for (const gt of gtrees) { const r = gt.check && rootTurn.get(gt.id); if (r) r.check = true }
  const conversation = (tree: string) => { const g = groupOf.get(tree); return g ? mergedOf.get(g) : undefined }
  return { trees: gtrees, turns: out, turnAt, conversation }
}

/** The turns from `first` down: a fork (a branch of a chat), as its ids. */
export function branchOf<T extends { id: string; parent: string | null }>(turns: T[], id: string): Set<string> {
  const kids = new Map<string, string[]>()
  for (const t of turns) if (t.parent) (kids.get(t.parent) ?? kids.set(t.parent, []).get(t.parent)!).push(t.id)
  const out = new Set([id]), stack = [id]
  while (stack.length) for (const k of kids.get(stack.pop()!) ?? []) if (!out.has(k)) { out.add(k); stack.push(k) }
  return out
}

/** Turns of the forks deleted from the list: `gone:<a fork's first node>` is when, kept on the chat. A
 *  fork written in since (its session went on elsewhere) is shown again: nothing new is ever hidden. */
function goneTurns(turns: Turn[], members: Tree[]): Set<string> {
  const out = new Set<string>()
  for (const m of members) for (const [k, at] of Object.entries(m.meta)) {
    if (!k.startsWith('gone:') || typeof at !== 'string') continue
    const first = turns.find(t => t.first === k.slice(5))
    if (!first) continue
    const ids = branchOf(turns, first.id)
    if (turns.every(t => !ids.has(t.id) || t.last_ts <= at)) for (const id of ids) out.add(id)
  }
  return out
}

interface Join { node: NodeId; ref: NodeId; moved?: boolean }
const joinCache = new WeakMap<Tree, Join[]>()
/** A tree's prompts that say which node of the chat they follow (thread.ts); `moved`: a note was put in
 *  before one since (its meta `follows`, which then says). */
function joinsOf(t: Tree): Join[] {
  let js = joinCache.get(t)
  if (!js) {
    js = []
    for (const n of t.nodes.values()) {
      if (n.role !== 'user') continue
      const b = n.content.find(x => x.t === 'text') as { md: string } | undefined
      const ref = b && b.md.startsWith('<') ? splitSeed(b.md).ref : undefined
      const moved = typeof n.meta?.follows === 'string' ? n.meta.follows : undefined
      if (moved ?? ref) js.push({ node: n.id, ref: (moved ?? ref)!, ...(moved ? { moved: true } : {}) })
    }
    joinCache.set(t, js)
  }
  return js
}

/** One tree from several sharing nodes: union of nodes, children rebuilt, the first tree's info. `over`:
 *  nodes that follow another than their own session says (thread.ts); `drop`: ones left out. */
export function mergeTrees(members: Tree[], over?: Map<NodeId, NodeId>, drop?: Set<NodeId>): Tree {
  const nodes = new Map<NodeId, Node>(), home = new Map<NodeId, string>()
  for (const m of members) for (const [id, n] of m.nodes) {
    if (nodes.has(id) || drop?.has(id)) continue
    const p = over?.get(id)
    nodes.set(id, p ? { ...n, parents: [p] } : n); home.set(id, m.info.id)
  }
  const children = new Map<NodeId, NodeId[]>()
  const roots: NodeId[] = []
  for (const n of nodes.values()) {
    const ps = n.parents.filter(p => nodes.has(p))
    if (!ps.length) roots.push(n.id)
    for (const p of ps) (children.get(p) ?? children.set(p, []).get(p)!).push(n.id)
  }
  const cmp = (a: NodeId, b: NodeId) => {
    const x = nodes.get(a)!, y = nodes.get(b)!
    return x.ts < y.ts ? -1 : x.ts > y.ts ? 1 : a < b ? -1 : 1
  }
  for (const c of children.values()) c.sort(cmp)
  roots.sort(cmp)
  return { info: members[0].info, nodes, children, roots, chunks: [], meta: members[0].meta, home }
}

const textOf = (n: Node) => n.content.filter(b => b.t === 'text').map(b => (b as { md: string }).md).join('\n')

interface CodexFacts { parent?: string; thread_source?: string; subagent?: string; started?: string }
const codexOf = (t: Tree) => t.meta.codex as CodexFacts | undefined
/** Prompts automated reviewers open with (Codex's guardian; safety and permission monitors). */
const CHECK_PROMPT = /^\s*(The following is the Codex agent history whose request action you are assessing|You are (?:a |an )?(?:security|safety|permission|approval) (?:monitor|reviewer|classifier))/i
function isCheck(t: Tree): boolean {
  const cx = codexOf(t)
  if (cx && (cx.subagent === 'guardian' || /guardian|review/.test(cx.thread_source ?? ''))) return true
  const first = [...t.nodes.values()].filter(n => n.role === 'user').sort((a, b) => (a.ts < b.ts ? -1 : 1))[0]
  return !!first && CHECK_PROMPT.test(textOf(first))
}
