// Chats and their forks as a tree, for the side lists: a chat, under it the forks taken from it (a
// session copied from it and continued, merged into it; or a chat seeded from one of its turns), under
// each fork its own forks. Each fork can be opened (at its newest turn) and renamed on its own.
import type { GraphTree, GraphTurn } from '../../core/src/forest.ts'

export interface ForkNode {
  id: string                 // the tree it is (a chat's group, or a fork's session merged into one)
  group: string              // the chat it is shown in
  title: string
  latest: GraphTurn | null   // its newest turn (what opening it shows)
  ts: string                 // its newest activity, its forks' included
  t: GraphTree               // its chat's entry (icon, folder, pages)
  root: boolean              // a chat of its own (not a fork merged into another)
  kids: ForkNode[]
}

/** The chats that are not forks of another, each with its forks under it; `of`: every node by id. */
export function forkForest(trees: GraphTree[], turns: GraphTurn[], titleOf?: (group: string) => string | undefined) {
  const byGroup = new Map<string, GraphTurn[]>(), byId = new Map(turns.map(t => [t.id, t]))
  for (const t of turns) (byGroup.get(t.group) ?? byGroup.set(t.group, []).get(t.group)!).push(t)
  const of = new Map<string, ForkNode>()
  const newest = (ts: GraphTurn[]) => ts.reduce<GraphTurn | null>((a, b) => (!a || b.last_ts > a.last_ts ? b : a), null)
  const firstOf = (ts: GraphTurn[]) => ts.reduce<GraphTurn | null>((a, b) => (!a || b.ts < a.ts ? b : a), null)
  for (const t of trees) {
    const ts = byGroup.get(t.id) ?? []
    const mine = ts.filter(x => x.tree === t.id || !(t.merged ?? []).includes(x.tree))
    const root: ForkNode = { id: t.id, group: t.id, title: t.title || titleOf?.(t.id) || firstOf(ts)?.title || '(untitled)', latest: newest(mine.length ? mine : ts),
      ts: newest(ts)?.last_ts ?? '', t, root: true, kids: [] }
    of.set(t.id, root)
    for (const f of t.forks ?? []) {
      const own = ts.filter(x => x.tree === f.id)
      if (!own.length) continue                     // (nothing of its own: the same as its chat)
      of.set(f.id, { id: f.id, group: t.id, title: f.title || firstOf(own)?.title || '(fork)', latest: newest(own), ts: newest(own)?.last_ts ?? '', t, root: false, kids: [] })
    }
    // each fork under the session its first turn left from
    for (const f of t.forks ?? []) {
      const n = of.get(f.id), first = firstOf(ts.filter(x => x.tree === f.id))
      const p = first?.parent ? byId.get(first.parent) : undefined
      if (n) (of.get(p && p.group === t.id && p.tree !== f.id ? p.tree : t.id) ?? root).kids.push(n)
    }
  }
  // a chat seeded from a turn of another (a fork of a chat that can't be resumed): under that one
  const child = new Set<string>()
  for (const t of trees) {
    const first = firstOf(byGroup.get(t.id) ?? [])
    const p = first?.parent ? byId.get(first.parent) : undefined
    if (!p || p.group === t.id || (first!.spawn && first!.spawn !== 'seed')) continue
    const host = of.get(p.tree) ?? of.get(p.group)
    if (host && host !== of.get(t.id)) { host.kids.push(of.get(t.id)!); child.add(t.id) }
  }
  // newest activity first, a fork's counting for the chat it is in
  const seen = new Set<ForkNode>()
  const settle = (n: ForkNode): string => {
    if (seen.has(n)) return n.ts
    seen.add(n)
    for (const k of n.kids) { const x = settle(k); if (x > n.ts) n.ts = x }
    n.kids.sort((a, b) => (a.ts < b.ts ? 1 : -1))
    return n.ts
  }
  const roots = trees.filter(t => !child.has(t.id)).map(t => of.get(t.id)!)
  roots.forEach(settle)
  return { roots, of, child }
}
