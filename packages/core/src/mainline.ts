// A chat's main line: the one rule for which branch carries on under its title on the canvas, which the
// title and the chat's row in the lists open, and which are listed as its forks. At a turn with more
// than one continuation, the one with the most turns below it goes on (ties: the earliest). Side notes,
// sessions other agents started and chats seeded from this one are never on it.

export interface LineTurn { id: string; parent: string | null; group: string; ts: string; spawn?: string; sticky?: unknown }

export interface MainLine<T> {
  /** each turn's continuations in its chat, the main one first */
  kids: Map<string, T[]>
  /** the turns that carry on from their parent */
  main: Set<string>
  /** each chat's first turns, earliest first */
  starts: Map<string, T[]>
  /** the last turn of a chat's main line */
  end: (group: string) => T | undefined
}

export function mainLine<T extends LineTurn>(turns: T[]): MainLine<T> {
  const byId = new Map(turns.map(t => [t.id, t]))
  const kids = new Map<string, T[]>(), starts = new Map<string, T[]>()
  for (const t of turns) {
    if (t.sticky || (t.spawn && t.spawn !== 'seed')) {
      if (!t.sticky && !(t.parent && byId.get(t.parent)?.group === t.group)) (starts.get(t.group) ?? starts.set(t.group, []).get(t.group)!).push(t)
      continue
    }
    const m = t.parent && byId.get(t.parent)?.group === t.group ? kids : starts, k = m === kids ? t.parent! : t.group
    ;(m.get(k) ?? m.set(k, []).get(k)!).push(t)
  }
  // how many turns are below each (children before parents, without recursion; a repeated id counts once)
  const size = new Map<string, number>()
  const stack: [T, boolean][] = [...starts.values()].flat().map(t => [t, false])
  while (stack.length) {
    const [t, done] = stack.pop()!
    if (done) { size.set(t.id, 1 + (kids.get(t.id) ?? []).reduce((n, k) => n + (size.get(k.id) ?? 0), 0)); continue }
    if (size.has(t.id)) continue
    size.set(t.id, 0)
    stack.push([t, true])
    for (const k of kids.get(t.id) ?? []) if (!size.has(k.id)) stack.push([k, false])
  }
  const early = (a: T, b: T) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1)
  for (const ks of kids.values()) ks.sort((a, b) => (size.get(b.id) ?? 0) - (size.get(a.id) ?? 0) || early(a, b))
  for (const ss of starts.values()) ss.sort(early)
  const main = new Set([...kids.values()].map(ks => ks[0].id))
  const end = (group: string) => {
    let t = starts.get(group)?.[0]
    const seen = new Set<string>()
    for (let n = t; n && !seen.has(n.id); n = kids.get(n.id)?.[0]) { seen.add(n.id); t = n }
    return t
  }
  return { kids, main, starts, end }
}
