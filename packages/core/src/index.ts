// index.sqlite: a derived, rebuildable cache of the logs (SPEC §1.2). Incremental: it remembers how
// far into each tree's log it has read and only reads the rest.
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { Store, buildTree, nodeText } from './store.ts'
import type { Node } from './types.ts'

const SCHEMA = `
create table if not exists trees (id text primary key, title text, adapter text, uri text, created text,
  last_ts text, nodes integer default 0, log_end integer default 0);
create table if not exists nodes (id text primary key, tree text not null, parent text, ts text, kind text,
  role text, model text, preview text);
create index if not exists nodes_tree on nodes(tree, ts);
create index if not exists nodes_parent on nodes(parent);
create virtual table if not exists fts using fts5(id unindexed, tree unindexed, text, tokenize='porter unicode61');
`

export class Index {
  readonly db: DatabaseSync
  readonly store: Store

  constructor(store: Store) {
    this.store = store
    this.db = new DatabaseSync(join(store.home, 'index.sqlite'))
    this.db.exec('pragma journal_mode=wal; pragma synchronous=normal;')
    this.db.exec(SCHEMA)
  }

  static rebuild(store: Store): Index {
    for (const f of ['index.sqlite', 'index.sqlite-wal', 'index.sqlite-shm']) rmSync(join(store.home, f), { force: true })
    const ix = new Index(store)
    ix.sync()
    return ix
  }

  /** Read whatever the logs gained since last time. Returns the number of nodes added. */
  sync(): number {
    let added = 0
    const getTree = this.db.prepare('select log_end, title from trees where id = ?')
    const upTree = this.db.prepare(`insert into trees (id, title, adapter, uri, created, last_ts, nodes, log_end)
      values (?, ?, ?, ?, ?, ?, ?, ?) on conflict(id) do update set title = coalesce(excluded.title, title),
      adapter = coalesce(excluded.adapter, adapter), uri = coalesce(excluded.uri, uri), created = coalesce(excluded.created, created),
      last_ts = max(coalesce(last_ts, ''), coalesce(excluded.last_ts, '')), nodes = nodes + excluded.nodes, log_end = excluded.log_end`)
    const insNode = this.db.prepare('insert or ignore into nodes values (?, ?, ?, ?, ?, ?, ?, ?)')
    const insFts = this.db.prepare('insert into fts (id, tree, text) values (?, ?, ?)')
    for (const id of this.store.treeIds()) {
      const row = getTree.get(id) as { log_end: number } | undefined
      const from = row?.log_end ?? 0
      if (this.store.treeSize(id) === from) continue
      const { events, end } = this.store.readEvents(id, from)
      const part = buildTree(events, id)
      let title: string | null = (part.meta.title as string) ?? part.info.title ?? null
      let last = ''
      let n = 0
      this.db.exec('begin')
      try {
        for (const node of part.nodes.values()) {
          const r = insNode.run(node.id, id, node.parents[0] ?? null, node.ts, node.kind, node.role ?? null, node.actor?.model ?? null, preview(node))
          if (r.changes) { insFts.run(node.id, id, nodeText(node)); n++ }
          if (node.ts > last) last = node.ts
        }
        upTree.run(id, title, part.info.adapter ?? null, part.info.uri ?? null, part.info.created || null, last || null, n, end)
        this.db.exec('commit')
      } catch (e) { this.db.exec('rollback'); throw e }
      added += n
    }
    return added
  }

  trees() {
    return this.db.prepare('select * from trees order by last_ts desc').all() as
      { id: string; title: string | null; adapter: string; uri: string; created: string; last_ts: string; nodes: number }[]
  }

  /** Full ids for a prefix (like git): trees and nodes. */
  resolve(prefix: string): { type: 'tree' | 'node'; id: string; tree: string }[] {
    const like = prefix.replace(/[\\%_]/g, c => '\\' + c) + '%'
    const t = this.db.prepare("select id, id as tree from trees where id like ? escape '\\' limit 5").all(like) as any[]
    const n = this.db.prepare("select id, tree from nodes where id like ? escape '\\' limit 5").all(like.toUpperCase()) as any[]
    return [...t.map(r => ({ type: 'tree' as const, ...r })), ...n.map(r => ({ type: 'node' as const, ...r }))]
  }

  /** `prefix`: the last word matches as a prefix (search as you type). */
  /** `phrase`: the words next to each other, in order (finding in one chat or document), not anywhere in a message. */
  search(q: string, limit = 20, prefix = false, phrase = false) {
    const ws = q.split(/\s+/).filter(Boolean)
    const fts = phrase && ws.length > 1 ? `"${ws.join(' ').replace(/"/g, '""')}"${prefix ? ' *' : ''}`
      : ws.map((w, i) => `"${w.replace(/"/g, '""')}"${prefix && i === ws.length - 1 ? '*' : ''}`).join(' ')
    if (!fts) return []
    return this.db.prepare(`select f.id, f.tree, n.ts, n.role, n.preview, snippet(fts, 2, '[', ']', '…', 12) as snip, bm25(fts) as rank
      from fts f join nodes n on n.id = f.id where fts match ? order by bm25(fts) limit ?`).all(fts, limit) as any[]
  }

  close() { this.db.close() }
}

export function preview(n: Node, max = 160): string {
  const s = nodeText(n).replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}
