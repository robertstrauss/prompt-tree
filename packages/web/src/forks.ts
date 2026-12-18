// Chats and their forks as a tree, for the side lists. A fork is a branch of a chat: at a turn with
// more than one continuation, every one but the main line (core/mainline.ts, as on the canvas) starts a fork; a chat seeded from a turn of another is a fork of that one.
// Forks of forks nest under them. Each can be opened (at its newest turn) and renamed on its own.
// Another agent's turns within a line (its model switched, §15.ae) are listed there too, though the chat
// itself stays one line.
import { familyOf, type GraphTree, type GraphTurn } from '../../core/src/forest.ts'
import { mainLine } from '../../core/src/mainline.ts'

export interface ForkNode {
  id: string                 // a chat's group, or a fork's first turn
  group: string              // the chat it is in
  title: string
  latest: GraphTurn | null   // its newest turn on its own line (what opening it shows)
  ts: string                 // its newest activity, its forks' included
  t: GraphTree               // its chat's entry (icon, folder, pages)
  root: boolean              // a chat of its own (not a branch of one)
  turn?: string              // a branch: its first turn (what renaming names)
  section?: boolean          // not a branch: another agent's turns within the line above it
  kids: ForkNode[]
}

const AGENT: Record<string, [string, string, GraphTree['by']]> = { 'claude-code': ['Claude', 'anthropic', 'claude'], codex: ['Codex', 'openai', 'codex'], gemini: ['Gemini', 'google', 'gemini'] }
/** An agent (a turn's `agent`: a program, or a model's id) by name. */
export const agentName = (a: string) => AGENT[a]?.[0] ?? a.split('/').pop()!
/** How many forks a chat has, at any depth (what goes with it when it is deleted). */
export const forksIn = (turns: GraphTurn[], group: string) =>
  [...mainLine(turns.filter(t => t.group === group)).kids.values()].reduce((s, ks) => s + Math.max(0, ks.length - 1), 0)

/** The chats that are not forks of another, each with its forks under it; `of`: every node by id;
 *  `at`: the node each turn is shown under. */
export function forkForest(trees: GraphTree[], turns: GraphTurn[], titleOf?: (group: string) => string | undefined) {
  const byGroup = new Map<string, GraphTurn[]>(), byId = new Map(turns.map(t => [t.id, t]))
  for (const t of turns) (byGroup.get(t.group) ?? byGroup.set(t.group, []).get(t.group)!).push(t)
  const line = mainLine(turns)
  const of = new Map<string, ForkNode>(), at = new Map<string, ForkNode>()
  const firstOf = (ts: GraphTurn[]) => ts.reduce<GraphTurn | null>((a, b) => (!a || b.ts < a.ts ? b : a), null)
  for (const t of trees) {
    const ts = byGroup.get(t.id) ?? []
    // a fork merged in from a session of its own keeps the name given to it there
    const memberName = new Map((t.forks ?? []).filter(f => f.title).map(f => [f.id, f.title!]))
    const root: ForkNode = { id: t.id, group: t.id, title: t.title || titleOf?.(t.id) || firstOf(ts)?.title || '(untitled)', latest: null, ts: '', t, root: true, kids: [] }
    of.set(t.id, root)
    const walk = (start: GraphTurn, node: ForkNode) => {
      const seen = new Set<string>(), others = new Map<string, ForkNode>()
      let own: string | undefined
      for (let x: GraphTurn | undefined = start; x && !seen.has(x.id); ) {
        seen.add(x.id); at.set(x.id, node)
        if (!node.latest || !node.root || start === line.starts.get(t.id)?.[0]) node.latest = x
        if (x.last_ts > node.ts) node.ts = x.last_ts
        own ??= x.agent
        if (x.agent && x.agent !== own) {
          let s = others.get(x.agent)
          if (!s) {
            const [, family, by] = AGENT[x.agent] ?? [, familyOf(x.agent)]
            s = { id: `${x.id}#${x.agent}`, group: t.id, title: `${agentName(x.agent)}: ${x.title}`, latest: null, ts: '', t: { ...t, adapter: undefined, mode: undefined, family, by } as GraphTree, root: false, section: true, kids: [] }
            others.set(x.agent, s); node.kids.push(s); of.set(s.id, s)
          }
          s.latest = x; s.ts = x.last_ts
        }
        const ks: GraphTurn[] = line.kids.get(x.id) ?? []
        for (const k of ks.slice(1)) {
          const f: ForkNode = { id: k.id, group: t.id, title: k.name || memberName.get(k.tree) || k.title || '(fork)', latest: null, ts: '', t, root: false, turn: k.id, kids: [] }
          of.set(k.id, f); node.kids.push(f); walk(k, f)
        }
        x = ks[0]
      }
    }
    for (const s of line.starts.get(t.id) ?? []) walk(s, root)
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
