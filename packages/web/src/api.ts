import { readSettings } from './settings.ts'
import type { GraphTurn as Turn, GraphTree } from '../../core/src/forest.ts'
import type { Block, Node } from '../../core/src/types.ts'

export type { Turn, Node }
export type TreeMeta = GraphTree
export interface Graph { trees: TreeMeta[]; turns: Turn[] }
/** `tree`: the chat it is in; `home`: the session it is kept in, when another of the chat's (§15.ae). */
export type PathNode = Node & { children: string[]; tree: string; home?: string }

/** fetch, with a network failure (server stopped or restarting) turned into a message that says so. */
async function get(url: string): Promise<Response> {
  try { return await fetch(url) } catch {
    throw new Error('Cannot reach the prompt-tree server. It may have stopped: start it again with `pnpm pt serve`, then retry.')
  }
}

async function failure(r: Response, what: string): Promise<Error> {
  const body = await r.json().catch(() => null) as { error?: string } | null
  return new Error(`${what}: ${body?.error ?? r.status}`)
}

// several reads can be in flight (a run ending, the store changing): one that was asked for earlier
// but answers later must not put back an older graph, which nothing would replace until the next
// change (a turn just written would be missing until the page is reloaded)
let graphSeq = 0, newest: { n: number; g: Graph } | null = null
export async function getGraph(): Promise<Graph> {
  const n = ++graphSeq
  const r = await get('/api/graph')
  if (!r.ok) throw await failure(r, 'graph')
  const g: Graph = await r.json()
  if (!newest || n > newest.n) newest = { n, g }
  return newest.g
}

/** The chat through a node: its ancestry, then on down the main line to a leaf. Cached, so hovering a
 *  card can start the fetch and opening it is instant. */
const paths = new Map<string, Promise<PathNode[]>>()
export function getPath(tree: string, node: string, fresh = false): Promise<PathNode[]> {
  const k = `${tree}/${node}`
  let p = fresh ? undefined : paths.get(k)
  if (!p) {
    p = (async () => {
      const r = await get(`/api/path/${encodeURIComponent(tree)}/${node}?down=1`)
      if (!r.ok) throw await failure(r, 'path')
      return r.json() as Promise<PathNode[]>
    })()
    p.catch(() => paths.delete(k))
    paths.set(k, p)
    if (paths.size > 16) paths.delete(paths.keys().next().value!)
  } else { paths.delete(k); paths.set(k, p) }       // most recently used last
  return p
}
/** After a node changed in place: paths fetched before are stale. */
export const forgetPaths = () => paths.clear()
export const prefetchPath = (t: { tree: string; last: string }) => { getPath(t.tree, t.last).catch(() => {}) }

/** One turn's nodes, first to last. */
export async function getTurn(tree: string, first: string, last: string): Promise<PathNode[]> {
  const r = await get(`/api/turn/${encodeURIComponent(tree)}/${first}/${last}`)
  if (!r.ok) throw await failure(r, 'turn')
  return r.json()
}

export interface SearchHit { id: string; snip: string; near?: boolean }
/** Semantic search's state: the local embedding model, how many turns it has embedded, any error (null: no model). */
export type Semantic = { model: string; done: number; total: number; error?: string } | null
/** `within`: finding in an open chat or document (the words as a phrase; nothing found by meaning only). */
export async function search(q: string, within = false): Promise<{ turns: SearchHit[]; semantic: Semantic }> {
  const r = await get(`/api/search?q=${encodeURIComponent(q)}${within ? '&within=1' : ''}`)
  if (!r.ok) throw await failure(r, 'search')
  return r.json()
}

export interface Repo { root: string; name: string; groups: string[]; last_ts: string }
export interface Commit { sha: string; parents: string[]; ts: string; author: string; subject: string; refs: string
  add: number; del: number; files: number; created: string[]; createdN: number; turn?: string; how?: 'sha' | 'subject' }

export async function getRepos(): Promise<Repo[]> {
  const r = await get('/api/git')
  if (!r.ok) throw await failure(r, 'git')
  return (await r.json()).repos
}
export async function getLog(repo: string): Promise<Commit[]> {
  const r = await get(`/api/git/log?repo=${encodeURIComponent(repo)}`)
  if (!r.ok) throw await failure(r, 'git log')
  return r.json()
}
export async function getShow(repo: string, sha: string): Promise<string> {
  const r = await get(`/api/git/show?repo=${encodeURIComponent(repo)}&sha=${sha}`)
  if (!r.ok) throw await failure(r, 'git show')
  return r.text()
}

export const blobUrl = (sha: string, mime?: string) => `/api/blob/${sha}${mime ? `?type=${encodeURIComponent(mime)}` : ''}`

/** Short model label and a colour family for badges and dots. */
export function modelBadge(model?: string): { label: string; hue: string } | null {
  if (!model) return null
  const m = model.toLowerCase()
  const fam = m.includes('opus') ? 'opus' : m.includes('sonnet') ? 'sonnet' : m.includes('haiku') ? 'haiku'
    : m.includes('fable') ? 'fable' : m.startsWith('gpt') || m.startsWith('o1') || m.startsWith('o3') || m.startsWith('o4') ? 'gpt'
    : m.includes('gemini') ? 'gemini' : 'other'
  const label = model.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/\[.*\]$/, '')
  return { label, hue: fam }
}

export function when(ts: string): string {
  const d = new Date(ts)
  if (Number.isNaN(+d)) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// ---- sending prompts, drafts ------------------------------------------------------------------

export interface ModelInfo { id: string; label: string; efforts?: string[]; effort?: string; context?: number }
export interface Agent { id: string; name: string; available: boolean; hint?: string; models: ModelInfo[] }
/** The effort chosen for a model (beside it in the prompt field), kept in this browser; '' is its default. */
const EFFORT_KEY = 'pt.effort'
export const effortFor = (model: string): string => { try { return JSON.parse(localStorage.getItem(EFFORT_KEY) ?? '{}')[model] ?? '' } catch { return '' } }
export const setEffortFor = (model: string, e: string) => {
  let all: Record<string, string> = {}
  try { all = JSON.parse(localStorage.getItem(EFFORT_KEY) ?? '{}') } catch { /* fresh */ }
  if (e) all[model] = e; else delete all[model]
  localStorage.setItem(EFFORT_KEY, JSON.stringify(all))
}
/** Versions and counts, for a bug report. */
export async function getAbout(): Promise<Record<string, unknown>> {
  const r = await get('/api/about')
  if (!r.ok) throw await failure(r, 'about')
  return r.json()
}
export async function getAgents(): Promise<Agent[]> {
  const r = await get('/api/agents')
  if (!r.ok) throw await failure(r, 'agents')
  return (await r.json()).agents
}

async function write(method: string, url: string, body: unknown): Promise<any> {
  let r: Response
  try { r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) } catch {
    throw new Error('Cannot reach the prompt-tree server. It may have stopped: start it again with `pnpm pt serve`, then retry.')
  }
  const j = await r.json().catch(() => ({}))
  // (the server's answer for a route it doesn't have: it is older than this page)
  if (r.status === 404 && j.error === 'not found') throw new Error('The server is older than this page: restart it (`pnpm pt serve`), then retry.')
  if (!r.ok) throw new Error(j.error ?? `${method} ${url}: ${r.status}`)
  return j
}

/** Send `text` after the node (a turn's last node) of `tree`; returns the run id. */
/** A new chat in a folder; returns the run (its pt_done carries the new turn). */
export async function newChat(req: { cwd: string; text: string; model: string; doc?: boolean; content?: Block[]; from?: { tree: string; node: string } }): Promise<string> {
  return (await write('POST', '/api/new', { ...req, effort: effortFor(req.model) || undefined, perm: permModeOf(req.model) || undefined, render: readSettings().renderTools })).run
}
export async function sendPrompt(req: { tree: string; node: string; text: string; model: string; branch: boolean }): Promise<string> {
  return (await write('POST', '/api/send', { ...req, effort: effortFor(req.model) || undefined, perm: permModeOf(req.model) || undefined, render: readSettings().renderTools })).run
}

/** A run's events, as they come: claude's stream-json, then { type: 'pt_done', turn?, error? }. */
export function runEvents(id: string, on: (e: any) => void): () => void {
  // the stream reconnects by itself (the server restarting, the computer waking): the server sends the
  // run's events from its start again, so the ones already had are skipped
  const es = new EventSource(`/api/run/${id}`)
  let seen = 0, at = 0
  // handed on a frame at a time: each event set alone would draw the chat again (dozens a second),
  // and once a drawing takes longer than the gap between events they pile up and come out in bursts
  // (the next frame, or 50 ms if frames are held back: a hidden or throttled page gets none)
  let queue: any[] = [], frame = 0, timer = 0
  const flush = () => { cancelAnimationFrame(frame); clearTimeout(timer); frame = timer = 0; const q = queue; queue = []; for (const e of q) on(e) }
  const later = () => { if (!timer) { frame = requestAnimationFrame(flush); timer = window.setTimeout(flush, 50) } }
  es.onopen = () => { at = 0 }
  es.onmessage = m => {
    if (++at <= seen) return
    seen = at
    try { const e = JSON.parse(m.data); queue.push(e); if (e.type === 'pt_done') { es.close(); flush() } else later() } catch { /* skip */ }
  }
  // given up on (the server no longer has the run): what it wrote is in the store; the chat reads that
  es.onerror = () => { if (es.readyState === EventSource.CLOSED) on({ type: 'pt_done', lost: true }) }
  return () => es.close()
}

export interface Draft { key: string; parent: string; text: string; model: string; updated: string }
export async function getDrafts(): Promise<Record<string, Draft>> {
  const r = await get('/api/drafts')
  if (!r.ok) throw await failure(r, 'drafts')
  return r.json()
}
export const putDraft = (d: Draft) => write('PUT', '/api/drafts', d)
export const deleteDraft = (key: string) => write('DELETE', '/api/drafts', { key })

// ---- the root folder picker --------------------------------------------------------------------

export interface Dirs { path: string; parent: string | null; home: string; dirs: string[]; files?: { name: string; size: number; mtime: string; tree?: string }[] }
/** Zotero's attachment folder, when Zotero is set up on this machine (once per page). */
let zotero: Promise<string | null> | null = null
export const getZotero = () => (zotero ??= fetch('/api/zotero').then(r => r.json()).then(j => j.storage ?? null, () => null))
export const makeDir = (path: string): Promise<{ path: string }> => write('POST', '/api/mkdir', { path })
export async function getDirs(path?: string, files = false): Promise<Dirs> {
  const r = await get(`/api/dirs?${path ? `path=${encodeURIComponent(path)}` : ''}${files ? '&files=1' : ''}`)
  if (!r.ok) throw await failure(r, 'folders')
  return r.json()
}

/** Mark the turn a sticky note's question made (with its quote), or dismiss it from beside the chat. */
export const setSticky = (turn: string, s: { quote?: string; dismissed?: boolean; kind?: 'ask' | 'note' }) => write('POST', '/api/sticky', { turn, ...s })

// ---- editing a rendered element's source (§2.4) ------------------------------------------------

export interface RunOut { code: number | null; out: string; ms: number; runtime: 'python' | 'js' | 'shell'; cwd?: string }
export const runCode = (r: { lang: string; src: string; tree?: string; node?: string }): Promise<RunOut> => write('POST', '/api/run-code', r)
/** Save an edit as a child of the message; returns the turn it starts. */
export const saveEdit = (r: { tree: string; node: string; block: number; from: string; to: string; run?: RunOut }): Promise<{ node: string; turn?: string }> =>
  write('POST', '/api/edit', r)
export const openExternal = (r: { text: string; kind: string; lang?: string }): Promise<{ id: string }> => write('POST', '/api/external', r)
export async function readExternal(id: string): Promise<{ text: string; mtime: number; file: string }> {
  const r = await get(`/api/external/${id}`)
  if (!r.ok) throw await failure(r, 'external file')
  return r.json()
}

// ---- documents (PDFs under the workspace) --------------------------------------------------------
export interface DocFile { path: string; name: string; size: number; mtime: string; tree: string; pages?: number }
/** The PDFs under a folder; its markdown notebooks are read on the server meanwhile (`changed`: trees that changed). */
export async function listDocs(root: string): Promise<{ docs: DocFile[]; changed: number }> {
  const r = await fetch(`/api/docs?root=${encodeURIComponent(root)}`)
  if (!r.ok) throw new Error(`docs: ${r.status}`)
  const j = await r.json()
  return { docs: j.docs, changed: j.changed ?? 0 }
}
export const pdfUrl = (path: string) => `/api/pdf?path=${encodeURIComponent(path)}`
export const importDoc = (path: string, pages: string[], title?: string, ars?: number[]): Promise<{ tree: string; added: number }> =>
  write('POST', '/api/doc', { path, pages, title, ars })

/** A note or a command rewritten in place (a command runs again). */
export const rewriteNode = (r: { tree: string; node: string; to: string; block?: number; from?: string }) => write('POST', '/api/rewrite', r).finally(forgetPaths)
/** Delete a note, a command or a pasted node (its children move up), or restore it (`undo`). */
export const deleteNode = (r: { tree: string; node: string; undo?: boolean }) => write('POST', '/api/delete', r).finally(forgetPaths)
/** A note after `after` (before `before`, its child, which then follows the note; else a branch): typed
 *  text, or a pasted copy of a node with a link to where it came from. */
export const insertNode = (r: { tree: string; after: string; before?: string; text?: string; content?: Block[]; ref?: { tree: string; node: string; turn?: string } }): Promise<{ node: string; turn?: string }> =>
  write('POST', '/api/insert', r).finally(forgetPaths)

/** A workspace's kept canvas (Work), from its .prompt-tree/workspace.json; null when none is kept. */
export interface ListState { files?: string; unfolded?: string[] }   // the file list's folder, the chats unfolded
export const getWorkspace = (root: string): Promise<({ open: string[]; sidebar?: boolean } & ListState) | null> =>
  get(`/api/workspace?root=${encodeURIComponent(root)}`).then(r => r.json()).then(j => j.ws ?? null)
export const saveWorkspace = (root: string, ws: { open: string[]; sidebar: boolean } & ListState): Promise<{ changed?: boolean }> => write('POST', '/api/workspace', { root, ...ws })
/** The workspace's note files and the notes kept the same (the files win); `changed`: the notes changed. */
/** Show a chat's or document's file (else its folder) in the system's file manager. */
export const reveal = (tree: string) => write('POST', '/api/reveal', { tree })
export const setTitle = (tree: string, title: string) => write('POST', '/api/title', { tree, title })
/** A fork (a branch of a chat, from its first turn) renamed. */
export const setForkName = (turn: string, title: string) => write('POST', '/api/forkname', { turn, title })
/** Chats that read or wrote a document's file: from the chat to the document. */
export const getLinks = (): Promise<{ from: string; to: string; kind: 'read' | 'wrote' }[]> => fetch('/api/links').then(r => r.json())
export const syncNotes = (root: string): Promise<{ changed?: boolean }> => write('POST', '/api/notes/sync', { root })
/** The list's ⋯ menu (SPEC §15): a file by path, or a chat by tree. */
export type ItemTarget = { path: string } | { tree: string }
export const itemOp = (t: ItemTarget, op: 'trash' | 'rename' | 'duplicate' | 'archive' | 'open', extra: Record<string, unknown> = {}) =>
  write('POST', '/api/item', { ...t, op, ...extra }) as Promise<{ ok: boolean; path?: string; did?: string; trashed?: string[] }>

/** What changed in the store, as the server tells it (`/api/events`): one stream, shared. Cached paths
 *  are dropped when anything changed (they are few and cheap to fetch again). */
const liveFns = new Set<(trees: string[]) => void>()
let liveSrc: EventSource | null = null
export function onStoreChange(f: (trees: string[]) => void): () => void {
  liveFns.add(f)
  if (!liveSrc) {
    // two ways of hearing of changes, so a lost one doesn't leave the page behind: the server's stream,
    // and asking it what changed since the version last heard of (every 10 s, and on waking, focusing or
    // coming back online). A new server start (`boot`) or a gap in versions: everything is read again
    let known: { v: number; boot: string } | null = null
    const tell = (trees: string[]) => { if (!trees.length) return; paths.clear(); for (const g of liveFns) g(trees) }
    const heard = (m: { v: number; boot?: string; trees: string[] }) => {
      const boot = m.boot ?? ''
      if (!known) { known = { v: m.v, boot }; return tell(m.trees) }
      if (boot !== known.boot) { known = { v: m.v, boot }; return tell(['*']) }
      if (m.v <= known.v) return                       // already had (the check and the stream both told)
      if (m.trees.length && m.v > known.v + 1) { const from = known.v; known = { v: m.v, boot }; return void ask(from, boot, m.trees) }
      known = { v: m.v, boot }
      tell(m.trees)
    }
    const ask = (from = known?.v, boot = known?.boot, also: string[] = []) => {
      if (from === undefined) return Promise.resolve()
      return get(`/api/changes?v=${from}&boot=${boot ?? ''}`).then(r => r.json()).then((m: { v: number; boot: string; trees: string[] }) => {
        if (m.boot !== known?.boot || m.v > (known?.v ?? -1)) known = { v: m.v, boot: m.boot }
        tell([...new Set([...m.trees, ...also])])
      }, () => { /* the server is away: asked again later */ })
    }
    liveSrc = new EventSource('/api/events')
    liveSrc.onmessage = e => { try { heard(JSON.parse(e.data)) } catch { /* skip */ } }
    const check = () => { if (document.visibilityState === 'visible') void ask() }
    const iv = window.setInterval(check, 10_000)
    window.addEventListener('focus', check); window.addEventListener('online', check); document.addEventListener('visibilitychange', check)
    stopLive = () => { clearInterval(iv); window.removeEventListener('focus', check); window.removeEventListener('online', check); document.removeEventListener('visibilitychange', check) }
  }
  return () => { liveFns.delete(f); if (!liveFns.size) { liveSrc?.close(); liveSrc = null; stopLive() } }
}
let stopLive = () => {}

/** The shell field's prompt (the chat's shell's own, as its rc files set it), where a command after `at`
 *  (or, in a new chat, in `cwd`) would run; kept, so it shows at once next time. null: a plain `$ `. */
const prompts = new Map<string, string | null>()
const promptKey = (at?: { tree: string; node: string }, cwd?: string) => (at ? `${at.tree}/${at.node}` : `cwd:${cwd ?? ''}`)
export const cachedPrompt = (at?: { tree: string; node: string }, cwd?: string) => prompts.get(promptKey(at, cwd))
export const shellPrompt = (at?: { tree: string; node: string }, cwd?: string) =>
  get(`/api/shellprompt?${new URLSearchParams({ ...(at ?? {}), ...(cwd ? { cwd } : {}) })}`).then(r => r.json())
    .then((j: { prompt?: string | null }) => { prompts.set(promptKey(at, cwd), j.prompt ?? null); return j.prompt ?? null })

/** The shell field's Tab: completions for the line's last word, where a command after `node` would run. */
export const shellComplete = (at: { tree: string; node: string } | undefined, line: string) =>
  get(`/api/complete?${new URLSearchParams({ line, ...(at ?? {}) })}`).then(r => r.json() as Promise<{ word: string; items: string[] }>)

// ---- permissions (perms.ts): an agent's questions, and its settings for a chat's project ----
export type PermAgent = 'claude' | 'codex' | 'gemini'
export interface PermConfig { agent: PermAgent; root: string; file: string; exists: boolean; text: string; suggested: string }
/** The page's Stop: the run ends where it is (what it wrote so far is kept, as its session has it). */
export const stopRun = (run: string) => write('POST', '/api/stop', { run })
export const answerPerm =(id: string, behavior: 'allow' | 'deny', always = false) => write('POST', '/api/perm/answer', { id, behavior, always })
export async function getPermConfig(agent: PermAgent, at: { tree: string; node: string }): Promise<PermConfig> {
  const r = await get(`/api/perm/config?agent=${agent}&tree=${encodeURIComponent(at.tree)}&node=${encodeURIComponent(at.node)}`)
  const j = await r.json()
  if (!r.ok) throw new Error(j.error ?? 'permissions')
  return j
}
export const savePermConfig = (agent: PermAgent, at: { tree: string; node: string }, text: string): Promise<PermConfig> => write('POST', '/api/perm/config', { agent, ...at, text })
export const applyPermSuggestion = (agent: PermAgent, at: { tree: string; node: string }): Promise<PermConfig> => write('POST', '/api/perm/suggest', { agent, ...at })
/** Which agent's permissions a model's chat has (none for notes, the shell or the API). */
export const permAgentOf = (model: string): PermAgent | null =>
  /^codex\//.test(model) ? 'codex' : /^gemini\//.test(model) ? 'gemini' : /^claude-/.test(model) ? 'claude' : null

/** The permission modes in the prompt bar, per agent ('' : the project's settings decide). */
export const PERM_MODES: Record<PermAgent, [string, string, string][]> = {
  claude: [['', 'Ask', 'Asks before edits and commands not allowed in the settings'], ['acceptEdits', 'Accept edits', 'Edits files without asking; asks before other commands'],
    ['auto', 'Auto', 'Decides itself what is safe to do without asking'], ['plan', 'Plan', 'Reads and plans only; changes nothing'],
    ['bypassPermissions', 'Full access', 'Does anything without asking (deny rules still apply)']],
  codex: [['', 'Project settings', "The project's codex.json, else Codex's own config"], ['read-only', 'Read only', 'Reads; asks for anything else'],
    ['ask', 'Ask', 'Works in the folder; asks before commands it does not trust'], ['auto', 'Auto', 'Works in the folder; asks to go outside it'],
    ['full', 'Full access', 'No sandbox, never asks']],
  gemini: [['', 'Ask', 'Asks before tools that change things'], ['auto_edit', 'Accept edits', 'Edits files without asking'],
    ['plan', 'Plan', 'Read only'], ['yolo', 'Full access', 'Does anything without asking']],
}
const PERM_KEY = 'pt.permmode'
export const permModeFor = (agent: PermAgent): string => { try { return JSON.parse(localStorage.getItem(PERM_KEY) ?? '{}')[agent] ?? '' } catch { return '' } }
export const setPermModeFor = (agent: PermAgent, mode: string) => {
  let all: Record<string, string> = {}
  try { all = JSON.parse(localStorage.getItem(PERM_KEY) ?? '{}') } catch { /* */ }
  localStorage.setItem(PERM_KEY, JSON.stringify({ ...all, [agent]: mode }))
}
function permModeOf(model: string): string { const a = permAgentOf(model); return a ? permModeFor(a) : '' }
