// A workspace's own folder, `.prompt-tree/` in its root (like Obsidian's vault folder): what this app keeps
// about the workspace, in plain files that read without it.
//   workspace.json            the canvas: what is open (left to right), the file list shown or not
//   notes/<item>/<note>.md    each sticky note (asked or written) on a chat or document under the root,
//                             as markdown with front matter: the passage, where it is, the answer
//   README.md                 this layout, for whoever finds the folder
// Notes are copied out (the store stays the source); a note edited here is not read back yet.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { stickyQuestion, stickyQuote, type Graph, type Tree } from '../../core/src/mod.ts'

export const DIR = '.prompt-tree'
const README = `# .prompt-tree

What prompt-tree keeps about this folder as a workspace, in plain files.

- \`workspace.json\`: the canvas in Work mode: the chats and documents open on it (left to right) and
  whether the file list is shown. Delete it to start from a blank canvas.
- \`notes/<chat or document>/<date> <question>.md\`: each sticky note on a chat or document in this folder,
  as markdown. The front matter says what it is on (the passage quoted, the page); the body is the
  question (or the note) and the answer. These are copies, rewritten when the app saves; editing them
  here does not change the app's notes yet.
`

export interface WorkspaceFile {
  v: 1
  open: string[]                 // the open chats and documents (their trees' ids), left to right
  sidebar?: boolean              // the file list shown
}

const file = (root: string) => join(resolve(root), DIR, 'workspace.json')

export function readWorkspace(root: string): WorkspaceFile | null {
  try {
    const j = JSON.parse(readFileSync(file(root), 'utf8'))
    return j && Array.isArray(j.open) ? { v: 1, open: j.open.map(String), sidebar: j.sidebar === undefined ? undefined : !!j.sidebar } : null
  } catch { return null }
}

export function writeWorkspace(root: string, w: { open?: unknown; sidebar?: unknown }) {
  const r = resolve(root)
  if (!existsSync(r)) throw new Error(`no folder at ${r}`)
  const open = Array.isArray(w.open) ? w.open.map(String).slice(0, 500) : []
  const out: WorkspaceFile = { v: 1, open, ...(w.sidebar === undefined ? {} : { sidebar: !!w.sidebar }) }
  mkdirSync(join(r, DIR), { recursive: true })
  if (!existsSync(join(r, DIR, 'README.md'))) writeFileSync(join(r, DIR, 'README.md'), README)
  writeFileSync(file(r), JSON.stringify(out, null, 2) + '\n')
}

const slug = (s: string, n = 60) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, n).replace(/-+$/, '') || 'untitled'
const yaml = (s: string) => JSON.stringify(s)       // a JSON string is a YAML string

/** The text of a turn's nodes (first to last, along parents), by role. */
function turnText(t: Tree | undefined, first: string, last: string): { user: string; answer: string } {
  const user: string[] = [], answer: string[] = []
  if (!t) return { user: '', answer: '' }
  const chain: string[] = []
  for (let id: string | undefined = last; id; id = t.nodes.get(id)?.parents[0]) { chain.unshift(id); if (id === first) break }
  for (const id of chain) {
    const n = t.nodes.get(id)
    if (!n) continue
    const md = n.content.map(b => (b.t === 'text' ? b.md : '')).filter(Boolean).join('\n\n')
    if (!md) continue
    ;(n.role === 'user' ? user : answer).push(md)
  }
  return { user: user.join('\n\n'), answer: answer.join('\n\n') }
}

/** Copy the sticky notes on chats and documents under `root` to `.prompt-tree/notes/`, one markdown file
 *  each; an item's folder is rewritten whole (a note deleted in the app goes here too). */
export function mirrorNotes(root: string, g: Graph, within: (group: string) => boolean, conv: (tree: string) => Tree | undefined): number {
  const r = resolve(root)
  const byId = new Map(g.turns.map(t => [t.id, t]))
  const title = new Map(g.trees.map(t => [t.id, t.title ?? t.id]))
  const byItem = new Map<string, { name: string; md: string }[]>()
  for (const t of g.turns) {
    if (!t.sticky || !t.parent) continue
    const on = byId.get(t.parent)
    if (!on || !within(on.group)) continue
    const { user, answer } = turnText(conv(t.tree), t.first, t.last)
    const q = stickyQuestion(user) || user
    const quote = t.sticky.quote || stickyQuote(user)
    const pageOf = on.title.match(/^p\. (\d+)/)?.[1]
    const front = [
      '---',
      `kind: ${t.sticky.kind ?? 'ask'}`,
      `on: ${yaml(title.get(on.group) ?? on.group)}`,
      ...(pageOf ? [`page: ${pageOf}`] : []),
      `passage: ${yaml(quote)}`,
      `created: ${t.ts}`,
      ...(t.sticky.dismissed ? ['dismissed: true'] : []),
      `id: ${yaml(t.id)}`,
      '---', '',
    ]
    const body = t.sticky.kind === 'note' ? q : `**Q:** ${q}\n\n${answer ? `**A:** ${answer}` : '_(no answer yet)_'}`
    const item = `${slug(title.get(on.group) ?? on.group)}-${on.group.replace(/[^a-z0-9]/gi, '').slice(-6)}`
    const list = byItem.get(item) ?? byItem.set(item, []).get(item)!
    list.push({ name: `${t.ts.slice(0, 10)} ${slug(q, 50)}.md`, md: front.join('\n') + body + '\n' })
  }
  const notes = join(r, DIR, 'notes')
  let n = 0
  for (const [item, list] of byItem) {
    const d = join(notes, item)
    if (existsSync(d)) for (const f of readdirSync(d)) if (f.endsWith('.md')) rmSync(join(d, f))
    mkdirSync(d, { recursive: true })
    const used = new Set<string>()
    for (const x of list) {
      let name = x.name
      for (let k = 2; used.has(name); k++) name = x.name.replace(/\.md$/, ` ${k}.md`)
      used.add(name)
      writeFileSync(join(d, name), x.md); n++
    }
  }
  return n
}
