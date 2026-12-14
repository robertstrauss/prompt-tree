// A workspace's own folder, `.prompt-tree/` in its root (like Obsidian's vault folder): what this app keeps
// about the workspace, in plain files that read without it.
//   workspace.json            the canvas: what is open (left to right), the file list shown or not
//   notes/<item>/<note>.md    each sticky note (asked or written) on a chat or document under the root,
//                             as markdown with front matter: the passage, where it is, the answer
//   README.md                 this layout, for whoever finds the folder
// The note files are what the notes are: one edited, deleted or added here is read back (readBackNotes)
// before they are written out again (mirrorNotes).
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { stickyPrompt, stickyQuestion, stickyQuote, type Graph, type Tree } from '../../core/src/mod.ts'

export const DIR = '.prompt-tree'
const README = `# .prompt-tree

What prompt-tree keeps about this folder as a workspace, in plain files.

- \`workspace.json\`: the canvas in Work mode: the chats and documents open on it (left to right) and
  whether the file list is shown, the folder it shows (\`files\`) and the chats unfolded in it (\`unfolded\`). Delete it to start from a blank canvas.
- \`notes/<chat or document>/<date> <question>.md\`: each sticky note on a chat or document in this folder,
  as markdown. The front matter says what it is on (the passage quoted, the page); the body is the
  note (or the question and its answer). Edit a note here and the app shows the edit; delete a file
  and its note is taken off the page; add a file to an item's folder with \`passage:\` (and \`page:\`
  in a document) in its front matter and it becomes a note there. (An asked question's answer is the
  agent's: an edit to it stays in the file only.) \`synced:\` is how the app tells an edit; \`id:\` ties a
  file to its note; \`notes/index.json\` lists the files the app wrote.
`

export interface WorkspaceFile {
  v: 1
  open: string[]                 // the open chats and documents (their trees' ids), left to right
  sidebar?: boolean              // the file list shown
  files?: string                 // the folder the file list shows (relative to the workspace when in it)
  unfolded?: string[]            // the chats and forks unfolded in the lists (their ids)
}

const file = (root: string) => join(resolve(root), DIR, 'workspace.json')

export function readWorkspace(root: string): WorkspaceFile | null {
  try {
    const j = JSON.parse(readFileSync(file(root), 'utf8'))
    return j && Array.isArray(j.open) ? { v: 1, open: j.open.map(String), sidebar: j.sidebar === undefined ? undefined : !!j.sidebar,
      ...(typeof j.files === 'string' ? { files: j.files } : {}), ...(Array.isArray(j.unfolded) ? { unfolded: j.unfolded.map(String) } : {}) } : null
  } catch { return null }
}

export function writeWorkspace(root: string, w: { open?: unknown; sidebar?: unknown; files?: unknown; unfolded?: unknown }) {
  const r = resolve(root)
  if (!existsSync(r)) throw new Error(`no folder at ${r}`)
  const open = Array.isArray(w.open) ? w.open.map(String).slice(0, 500) : []
  const out: WorkspaceFile = { v: 1, open, ...(w.sidebar === undefined ? {} : { sidebar: !!w.sidebar }),
    ...(typeof w.files === 'string' ? { files: w.files } : {}), ...(Array.isArray(w.unfolded) ? { unfolded: w.unfolded.map(String).slice(0, 500) } : {}) }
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

const hash = (s: string) => createHash('sha1').update(s.replace(/\r\n/g, '\n').trim()).digest('hex').slice(0, 10)

/** A note file: its front matter (flat `key: value`, values JSON-quoted or bare) and its body. */
export function parseNote(md: string): { front: Record<string, string>; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(md.replace(/\r\n/g, '\n'))
  if (!m) return { front: {}, body: md }
  const front: Record<string, string> = {}
  for (const l of m[1].split('\n')) {
    const k = /^([\w-]+):\s*(.*)$/.exec(l)
    if (!k) continue
    let v = k[2].trim()
    if (v.startsWith('"')) try { v = JSON.parse(v) } catch { /* as written */ }
    front[k[1]] = v
  }
  return { front, body: m[2].replace(/^\n+/, '') }
}

interface NoteFile { path: string; item: string; front: Record<string, string>; body: string; edited: boolean }
function readNotes(r: string): NoteFile[] {
  const notes = join(r, DIR, 'notes'), out: NoteFile[] = []
  if (!existsSync(notes)) return out
  for (const item of readdirSync(notes, { withFileTypes: true })) {
    if (!item.isDirectory()) continue
    for (const f of readdirSync(join(notes, item.name))) {
      if (!f.endsWith('.md')) continue
      const path = join(notes, item.name, f)
      const { front, body } = parseNote(readFileSync(path, 'utf8'))
      out.push({ path, item: item.name, front, body, edited: front.synced !== hash(body) })
    }
  }
  return out
}
const indexFile = (r: string) => join(r, DIR, 'notes', 'index.json')
const readIndex = (r: string): Record<string, string> => { try { return JSON.parse(readFileSync(indexFile(r), 'utf8')) } catch { return {} } }

/** What reading notes back can do to the store. */
export interface NoteActs {
  /** a note's text rewritten (the prompt: passage quoted, then the text) */
  rewrite: (turn: string, prompt: string) => void
  dismiss: (turn: string) => void
  /** a new note on a turn, about a passage; its turn's id */
  create: (on: string, quote: string, text: string) => string | undefined
}

/** The item folder a group's notes go in. */
export const itemOf = (title: string, group: string) => `${slug(title)}-${group.replace(/[^a-z0-9]/gi, '').slice(-6)}`

/** Read `.prompt-tree/notes/` back, the files being what the notes are: a note's file edited rewrites it
 *  (an asked question's answer is the agent's, so an edited ask is left as the file has it, not read
 *  back and not overwritten); a file deleted, or marked `dismissed: true`, takes its note off the page;
 *  a new file in an item's folder with a `passage:` (and `page:`, in a document) becomes a note there.
 *  Says whether anything changed. */
export function readBackNotes(root: string, g: Graph, within: (group: string) => boolean, acts: NoteActs): boolean {
  const r = resolve(root)
  const files = readNotes(r), index = readIndex(r)
  if (!files.length && !Object.keys(index).length) return false
  const byId = new Map(g.turns.map(t => [t.id, t]))
  let changed = false
  const seen = new Set<string>()
  for (const f of files) {
    const id = f.front.id
    if (id) {
      seen.add(id)
      const t = byId.get(id)
      if (!t?.sticky || t.sticky.dismissed) continue
      if (f.front.dismissed === 'true') { acts.dismiss(id); changed = true; continue }
      if (f.edited && (t.sticky.kind ?? 'ask') === 'note') { acts.rewrite(id, stickyPrompt(t.sticky.quote, f.body.trim())); changed = true }
      continue
    }
    // a new note, written here: on the item its folder names, at the passage
    const quote = (f.front.passage ?? '').trim()
    if (!quote || !f.body.trim()) continue
    const group = g.trees.find(t => within(t.id) && itemOf(t.title ?? t.id, t.id) === f.item)?.id
    if (!group) continue
    const flat = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()
    const turns = g.turns.filter(t => t.group === group && !t.sticky && (!f.front.page || t.title.startsWith(`p. ${f.front.page}`)))
    const on = turns.find(t => flat(`${t.title} ${t.preview}`).includes(flat(quote).slice(0, 60))) ?? (f.front.page ? turns[0] : undefined)
    if (!on) continue
    const made = acts.create(on.id, quote, f.body.trim())
    if (made) { rmSync(f.path); changed = true }        // written again, as the note it now is (with its id)
  }
  for (const id of Object.keys(index)) {                // a file deleted: its note goes too
    const t = byId.get(id)
    if (seen.has(id) || !t?.sticky || t.sticky.dismissed) continue
    acts.dismiss(id); changed = true
  }
  return changed
}

/** Copy the sticky notes on chats and documents under `root` to `.prompt-tree/notes/`, one markdown file
 *  each (a dismissed note has none). A note keeps its file's name; a file edited by hand that could not
 *  be read back (an asked question) is left as it is. `notes/index.json` lists the files written, so a
 *  file deleted is known to be. */
export function mirrorNotes(root: string, g: Graph, within: (group: string) => boolean, conv: (tree: string) => Tree | undefined): number {
  const r = resolve(root)
  const byId = new Map(g.turns.map(t => [t.id, t]))
  const title = new Map(g.trees.map(t => [t.id, t.title ?? t.id]))
  const files = readNotes(r), fileOf = new Map(files.filter(f => f.front.id).map(f => [f.front.id, f]))
  const notes = join(r, DIR, 'notes')
  const index: Record<string, string> = {}
  let n = 0
  for (const t of g.turns) {
    if (!t.sticky || !t.parent || t.sticky.dismissed) continue
    const on = byId.get(t.parent)
    if (!on || !within(on.group)) continue
    const { user, answer } = turnText(conv(t.tree), t.first, t.last)
    const q = stickyQuestion(user) || user
    const quote = t.sticky.quote || stickyQuote(user)
    const pageOf = on.title.match(/^p\. (\d+)/)?.[1]
    const body = (t.sticky.kind === 'note' ? q : `**Q:** ${q}\n\n${answer ? `**A:** ${answer}` : '_(no answer yet)_'}`) + '\n'
    const front = [
      '---',
      `kind: ${t.sticky.kind ?? 'ask'}`,
      `on: ${yaml(title.get(on.group) ?? on.group)}`,
      ...(pageOf ? [`page: ${pageOf}`] : []),
      `passage: ${yaml(quote)}`,
      `created: ${t.ts}`,
      `id: ${yaml(t.id)}`,
      `synced: ${hash(body)}`,
      '---', '',
    ]
    const was = fileOf.get(t.id)
    const d = join(notes, itemOf(title.get(on.group) ?? on.group, on.group))
    let path = was?.path
    if (!path) {
      mkdirSync(d, { recursive: true })
      const base = `${t.ts.slice(0, 10)} ${slug(q, 50)}`
      path = join(d, `${base}.md`)
      for (let k = 2; existsSync(path); k++) path = join(d, `${base} ${k}.md`)
    }
    index[t.id] = relative(notes, path)
    n++
    if (was?.edited && t.sticky.kind !== 'note') continue   // an ask edited by hand (not read back): as it is
    const md = front.join('\n') + body
    if (!was || readFileSync(path, 'utf8') !== md) writeFileSync(path, md)
  }
  for (const f of files) {                               // the files of notes taken off the page
    const id = f.front.id
    if (!id || index[id]) continue
    // only a note this store knows was taken off; one it doesn't know (another store's, another app's)
    // is left as it is, and stays listed
    const t = byId.get(id)
    if (t?.sticky?.dismissed || (t && !t.sticky)) rmSync(f.path)
    else if (!t) index[id] = relative(notes, f.path)
  }
  if (n || existsSync(notes)) { mkdirSync(notes, { recursive: true }); writeFileSync(indexFile(r), JSON.stringify(index, null, 2) + '\n') }
  return n
}
