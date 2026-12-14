// Chats and their forks as a tree, for the side lists. A fork is a branch of a chat: at a turn with
// more than one continuation, every one but the main line (the one with the most turns below it, as
// the chat view picks) starts a fork; a chat seeded from a turn of another is a fork of that one.
// Forks of forks nest under them. Each can be opened (at its newest turn) and renamed on its own.
import type { GraphTree, GraphTurn } from '../../core/src/forest.ts'

export interface ForkNode {
  id: string                 // a chat's group, or a fork's first turn
  group: string              // the chat it is in
  title: string
  latest: GraphTurn | null   // its newest turn on its own line (what opening it shows)
  ts: string                 // its newest activity, its forks' included
  t: GraphTree               // its chat's entry (icon, folder, pages)
  root: boolean              // a chat of its own (not a branch of one)
  turn?: string              // a branch: its first turn (what renaming names)
  kids: ForkNode[]
}

/** The chats that are not forks of another, each with its forks under it; `of`: every node by id;
 *  `at`: the node each turn is shown under. */
export function forkForest(trees: GraphTree[], turns: GraphTurn[], titleOf?: (group: string) => string | undefined) {
  const byGroup = new Map<string, GraphTurn[]>(), byId = new Map(turns.map(t => [t.id, t]))
  for (const t of turns) (byGroup.get(t.group) ?? byGroup.set(t.group, []).get(t.group)!).push(t)
  const of = new Map<string, ForkNode>(), at = new Map<string, ForkNode>()
  const firstOf = (ts: GraphTurn[]) => ts.reduce<GraphTurn | null>((a, b) => (!a || b.ts < a.ts ? b : a), null)
  for (const t of trees) {
    const ts = byGroup.get(t.id) ?? []
    // a fork merged in from a session of its own keeps the name given to it there
    const memberName = new Map((t.forks ?? []).filter(f => f.title).map(f => [f.id, f.title!]))
    const root: ForkNode = { id: t.id, group: t.id, title: t.title || titleOf?.(t.id) || firstOf(ts)?.title || '(untitled)', latest: null, ts: '', t, root: true, kids: [] }
    of.set(t.id, root)
    // the chat's own turns as a tree (side notes and other agents' sessions are not forks)
    const inChat = new Set(ts.map(x => x.id)), kids = new Map<string, GraphTurn[]>(), starts: GraphTurn[] = []
    for (const x of ts) {
      if (x.sticky || (x.spawn && x.spawn !== 'seed')) continue
      if (x.parent && inChat.has(x.parent)) (kids.get(x.parent) ?? kids.set(x.parent, []).get(x.parent)!).push(x)
      else starts.push(x)
    }
    // how many turns are below each (one pass, children before parents; a repeated id counts once)
    const size = new Map<string, number>()
    const stack: [GraphTurn, boolean][] = starts.map(s => [s, false])
    while (stack.length) {
      const [x, done] = stack.pop()!
      if (done) { size.set(x.id, 1 + (kids.get(x.id) ?? []).reduce((n, k) => n + (size.get(k.id) ?? 0), 0)); continue }
      if (size.has(x.id)) continue
      size.set(x.id, 0)
      stack.push([x, true])
      for (const k of kids.get(x.id) ?? []) if (!size.has(k.id)) stack.push([k, false])
    }
    // each turn's continuations, the main line first (most below it, then the earliest)
    const sorted = (id: string) => (kids.get(id) ?? []).sort((a, b) => (size.get(b.id) ?? 0) - (size.get(a.id) ?? 0) || (a.ts < b.ts ? -1 : 1))
    const walk = (start: GraphTurn, node: ForkNode) => {
      const seen = new Set<string>()
      for (let x: GraphTurn | undefined = start; x && !seen.has(x.id); ) {
        seen.add(x.id); at.set(x.id, node)
        if (!node.latest || x.last_ts > node.latest.last_ts) node.latest = x
        if (x.last_ts > node.ts) node.ts = x.last_ts
        const ks = sorted(x.id)
        for (const k of ks.slice(1)) {
          const f: ForkNode = { id: k.id, group: t.id, title: k.name || memberName.get(k.tree) || k.title || '(fork)', latest: null, ts: '', t, root: false, turn: k.id, kids: [] }
          of.set(k.id, f); node.kids.push(f); walk(k, f)
        }
        x = ks[0]
      }
    }
    for (const s of starts.sort((a, b) => (a.ts < b.ts ? -1 : 1))) walk(s, root)
    if (!root.latest) root.latest = ts.reduce<GraphTurn | null>((a, b) => (!a || b.last_ts > a.last_ts ? b : a), null)
    root.ts ||= root.latest?.last_ts ?? ''
  }
  // a chat seeded from a turn of another (a fork of a chat that can't be resumed): under that turn's fork
  const child = new Set<string>()
  for (const t of trees) {
    const first = firstOf(byGroup.get(t.id) ?? [])
    const p = first?.parent ? byId.get(first.parent) : undefined
    if (!p || p.group === t.id || (first!.spawn && first!.spawn !== 'seed')) continue
    const host = at.get(p.id) ?? of.get(p.group)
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
  return { roots, of, at, child }
}
