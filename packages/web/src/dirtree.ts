// The folders the chats worked in, as a tree under the chosen root folder, for the canvas's top: each
// chat hangs off the folder it had workspace access to, folders hang off their parents up to the root.
// Pure (tested).
//   - a folder with no chats of its own and a single subfolder merges into it ("a/b"), so a deep
//     path doesn't make a tall stalk;
//   - with `lift`, a folder holding just one document and no subfolders is no folder of its own: the
//     document hangs off the folder above (Zotero keeps each PDF in its own storage/<KEY>/ folder);
//   - columns are ordered depth first, each folder's subtrees by their most recent chat, so every
//     folder's chats sit side by side and its wires don't cross another's.

export interface DirNode {
  path: string              // absolute
  name: string              // shown: the last folder name (or merged names, "a/b")
  depth: number             // rows below the root
  dirs: DirNode[]
  groups: string[]          // chats whose working directory this is
  last: string              // most recent activity below it
}

const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)
export const within = (cwd: string | undefined, root: string) => {
  if (!root) return true
  if (!cwd) return false
  const r = trim(root), c = trim(cwd)
  return c === r || c.startsWith(r === '/' ? '/' : r + '/')
}
const base = (p: string) => p.split('/').filter(Boolean).at(-1) ?? '/'

/** The deepest folder holding all of `paths` ('' for none). */
export function commonDir(paths: string[]): string {
  if (!paths.length) return ''
  let parts = trim(paths[0]).split('/')
  for (const p of paths.slice(1)) {
    const q = trim(p).split('/')
    let i = 0
    while (i < parts.length && i < q.length && parts[i] === q[i]) i++
    parts = parts.slice(0, i)
  }
  return parts.join('/') || '/'
}

/** `lift`: which documents may lose a folder of their own (true: any). `order`: the columns' order (Work:
 *  the order they were opened in or dragged to), in place of recency; a folder sits where its first is. */
export function dirTree(chats: { group: string; cwd?: string; last: string }[], root: string, lift: boolean | ((group: string) => boolean) = false, colOrder?: Map<string, number>): { tree: DirNode; rank: Map<string, number>; height: number } {
  const r = trim(root || commonDir(chats.flatMap(c => (c.cwd ? [c.cwd] : []))) || '/')
  const top: DirNode = { path: r, name: base(r), depth: 0, dirs: [], groups: [], last: '' }
  for (const c of chats) {
    let n = top
    const rest = c.cwd && within(c.cwd, r) ? trim(c.cwd).slice(r === '/' ? 1 : r.length + 1).split('/').filter(Boolean) : []
    for (const part of rest) {
      let k = n.dirs.find(d => d.name === part)
      if (!k) n.dirs.push(k = { path: n.path === '/' ? `/${part}` : `${n.path}/${part}`, name: part, depth: 0, dirs: [], groups: [], last: '' })
      n = k
    }
    n.groups.push(c.group)
  }
  if (lift) {
    const may = typeof lift === 'function' ? lift : () => true
    const up = (n: DirNode) => {
      n.dirs.forEach(up)
      n.dirs = n.dirs.filter(d => (!d.dirs.length && d.groups.length === 1 && may(d.groups[0]) ? (n.groups.push(d.groups[0]), false) : true))
    }
    up(top)
  }
  // with an order, "later" is "further left": the same sorts below then follow it
  const lastOf = new Map(chats.map(c => [c.group, colOrder ? String(1e9 - (colOrder.get(c.group) ?? 1e9 - 1)).padStart(12, '0') : c.last]))
  const rank = new Map<string, number>()
  let height = 0
  const walk = (n: DirNode, depth: number): DirNode => {
    while (n !== top && !n.groups.length && n.dirs.length === 1) {      // a stalk: merge it
      const k = n.dirs[0]
      n = { ...k, name: `${n.name}/${k.name}` }
    }
    n.depth = depth
    height = Math.max(height, depth)
    n.dirs = n.dirs.map(d => walk(d, depth + 1))
    n.groups.sort((a, b) => ((lastOf.get(b) ?? '') > (lastOf.get(a) ?? '') ? 1 : -1))
    n.last = [...n.groups.map(g => lastOf.get(g) ?? ''), ...n.dirs.map(d => d.last)].reduce((a, b) => (b > a ? b : a), '')
    n.dirs.sort((a, b) => (b.last > a.last ? 1 : b.last < a.last ? -1 : 0))
    return n
  }
  const tree = walk(top, 0)
  // depth first, newest first at each level: a folder's own chats, then its subfolders, interleaved by recency
  const order = (n: DirNode) => {
    const parts: ({ g: string; last: string } | { d: DirNode; last: string })[] = [
      ...n.groups.map(g => ({ g, last: lastOf.get(g) ?? '' })), ...n.dirs.map(d => ({ d, last: d.last }))]
    parts.sort((a, b) => (b.last > a.last ? 1 : b.last < a.last ? -1 : 0))
    for (const p of parts) if ('g' in p) rank.set(p.g, rank.size); else order(p.d)
  }
  order(tree)
  return { tree, rank, height }
}

/** A chat's repository: the one it worked in; else, for a folder outside any, the nearest repository by
 *  path: an enclosing one first, then one inside it, then the one sharing the longest path with it. */
export function repoFor<R extends { root: string; groups: string[] }>(repos: R[], group: string, cwd?: string): R | undefined {
  const own = repos.find(r => r.groups.includes(group))
  if (own || !cwd) return own
  const parts = (p: string) => p.replace(/\/+$/, '').split('/')
  const c = parts(cwd)
  let best: R | undefined, score = -1
  for (const r of repos) {
    const q = parts(r.root)
    let i = 0
    while (i < c.length && i < q.length && c[i] === q[i]) i++
    // enclosing (all of the root shared) > inside the folder (all of the folder shared) > common prefix
    const s = (i === q.length ? 2000 : i === c.length ? 1000 - (q.length - i) : 0) + i
    if (i > 2 && s > score) { best = r; score = s }
  }
  return best
}
