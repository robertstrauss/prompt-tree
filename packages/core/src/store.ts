// On-disk store (SPEC §1.2): append-only JSONL event logs + content-addressed blobs.
// The logs are the source of truth; everything else (index.sqlite) is rebuilt from them.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { splitSeed } from './turns.ts'
import type { BlobRef, Event, Node, NodeId, TreeId, TreeInfo } from './types.ts'

export const defaultHome = () => process.env.PT_HOME ?? join(homedir(), '.prompt-tree')

export interface Tree {
  info: TreeInfo
  nodes: Map<NodeId, Node>          // meta events already applied
  children: Map<NodeId, NodeId[]>   // in timestamp order
  roots: NodeId[]
  chunks: Extract<Event, { e: 'chunk' }>[]
  meta: Record<string, unknown>     // tree-level meta (title overrides, pins)
  gone?: Map<NodeId, NodeId[]>      // deleted nodes: their parents (what follows one, in another tree, hangs from those)
  home?: Map<NodeId, TreeId>        // several trees merged into one: the tree each node is kept in
}

export class Store {
  readonly home: string

  constructor(home = defaultHome()) {
    this.home = home
    mkdirSync(join(home, 'trees'), { recursive: true })
    mkdirSync(join(home, 'blobs'), { recursive: true })
  }

  // ---- blobs ----------------------------------------------------------------------------
  blobPath(ref: BlobRef) { return join(this.home, 'blobs', ref.slice(0, 2), ref) }

  putBlob(data: string | Uint8Array): BlobRef {
    const ref = createHash('sha256').update(data).digest('hex')
    const p = this.blobPath(ref)
    if (!existsSync(p)) {
      mkdirSync(join(this.home, 'blobs', ref.slice(0, 2)), { recursive: true })
      const tmp = `${p}.${process.pid}.tmp`
      writeFileSync(tmp, data)
      renameSync(tmp, p)                  // atomic: a blob is either absent or complete
    }
    return ref
  }

  getBlob(ref: BlobRef): Buffer { return readFileSync(this.blobPath(ref)) }

  // ---- trees ----------------------------------------------------------------------------
  treePath(id: TreeId) { return join(this.home, 'trees', `${safe(id)}.jsonl`) }

  treeIds(): TreeId[] {
    return readdirSync(join(this.home, 'trees')).filter(f => f.endsWith('.jsonl')).map(f => f.slice(0, -6))
  }

  hasTree(id: TreeId) { return existsSync(this.treePath(id)) }

  append(id: TreeId, events: Event[]) {
    if (!events.length) return
    appendFileSync(this.treePath(id), events.map(e => JSON.stringify(e) + '\n').join(''))
    for (const f of this.listeners) f(id)
  }

  private listeners = new Set<(id: TreeId) => void>()
  /** Called with a tree's id after each append to it (the server tells open pages what changed). */
  onChange(f: (id: TreeId) => void): () => void { this.listeners.add(f); return () => this.listeners.delete(f) }

  /** Raw events, optionally from a byte offset (for incremental indexing). */
  readEvents(id: TreeId, from = 0): { events: Event[]; end: number } {
    const buf = readFileSync(this.treePath(id))
    const end = buf.lastIndexOf(0x0a) + 1                  // ignore a half-written last line
    const events: Event[] = []
    if (end <= from) return { events, end: Math.max(end, from) }
    for (const line of buf.subarray(from, end).toString('utf8').split('\n')) {
      if (line) events.push(JSON.parse(line))
    }
    return { events, end }
  }

  treeSize(id: TreeId) { return statSync(this.treePath(id)).size }

  load(id: TreeId): Tree { return buildTree(this.readEvents(id).events, id) }
}

export function buildTree(events: Event[], id: TreeId): Tree {
  const t: Tree = { info: { id, created: '' }, nodes: new Map(), children: new Map(), roots: [], chunks: [], meta: {} }
  for (const ev of events) {
    if (ev.e === 'tree') t.info = { ...t.info, ...ev.tree }
    else if (ev.e === 'node') { if (!t.nodes.has(ev.node.id)) t.nodes.set(ev.node.id, ev.node) }
    else if (ev.e === 'chunk') t.chunks.push(ev)
    else if (ev.e === 'meta') {
      let target: Record<string, unknown> | undefined = t.meta
      if (ev.id !== id) {
        const n = t.nodes.get(ev.id)
        target = n ? (n.meta ??= {}) : undefined
      }
      if (target) for (const [k, v] of Object.entries(ev.set)) v === null ? delete target[k] : (target[k] = v)
      // the one structural override: an importer correcting a parent link it got before all lines were in
      const n = t.nodes.get(ev.id)
      if (n && Array.isArray(ev.set.parents)) { n.parents = ev.set.parents as NodeId[]; delete n.meta!.parents }
      // a note or a command rewritten in place (only what the user wrote: an agent's reply is never changed)
      if (n && Array.isArray(ev.set.content)) { n.content = ev.set.content as Node['content']; delete n.meta!.content; n.meta!.rewritten = ev.ts }
    }
  }
  // deleted nodes (a meta `deleted: true`) go; their children hang from their parents instead
  for (const n of [...t.nodes.values()]) {
    if (!n.meta?.deleted) continue
    t.nodes.delete(n.id); (t.gone ??= new Map()).set(n.id, n.parents)
    for (const c of t.nodes.values()) if (c.parents.includes(n.id)) c.parents = [...new Set(c.parents.flatMap(p => (p === n.id ? n.parents : [p])))]
  }
  for (const n of t.nodes.values()) {
    const ps = n.parents.filter(p => t.nodes.has(p))
    if (!ps.length) t.roots.push(n.id)
    for (const p of ps) (t.children.get(p) ?? t.children.set(p, []).get(p)!).push(n.id)
  }
  const byTs = (a: NodeId, b: NodeId) => cmp(t.nodes.get(a)!, t.nodes.get(b)!)
  for (const c of t.children.values()) c.sort(byTs)
  t.roots.sort(byTs)
  return t
}

const cmp = (a: Node, b: Node) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

const safe = (s: string) => s.replace(/[^A-Za-z0-9._~-]/g, '_')   // must keep ids intact: treeIds() reads them back from file names

/** Plain text of a node, for search and one-line previews. */
export function nodeText(n: Node): string {
  const out: string[] = []
  const walk = (bs: import('./types.ts').Block[]) => {
    for (const b of bs) {
      if (b.t === 'text') { const s = splitSeed(b.md); out.push(s.ref ? s.prompt : b.md) }   // (not the chat it was handed: that is there already)
      else if (b.t === 'code') { out.push(b.src); if (b.outputs) walk(b.outputs) }
      else if (b.t === 'thinking' && b.text) out.push(b.text)
      else if (b.t === 'tool_use') out.push(`${b.name} ${typeof b.input === 'string' ? b.input : JSON.stringify(b.input)}`)
      else if (b.t === 'tool_result') walk(b.content)
      else if (b.t === 'file') out.push(b.name)
      else if (b.t === 'image' && b.alt) out.push(b.alt)
    }
  }
  walk(n.content)
  return out.join('\n')
}
