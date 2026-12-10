// Where trees come from (SPEC §1.4, §7, §17): every kind of file prompt-tree reads, in one table.
// A source says which files are its own, how a file becomes a tree (or brings its tree up to date),
// and, for files edited here, how a node's part is written back, inserted after another or removed.
// A node's place in its file is always `node.source.anchor`; the file is `node.source.uri`.
//
// Everything that used to ask "is this markdown? a script? a Codex session?" asks the table instead:
// syncing, rewriting, inserting, deleting, the document kind, the text a part is edited as.
import { createHash } from 'node:crypto'
import type { Node } from './types.ts'
import type { Store } from './store.ts'
import * as claudeCode from './adapters/claudeCode.ts'
import * as codex from './adapters/codex.ts'
import * as gemini from './adapters/gemini.ts'
import * as markdown from './adapters/markdown.ts'
import * as script from './adapters/script.ts'

export interface Source {
  adapter: string                     // `info.adapter` of its trees, `source.adapter` of their nodes
  kind: 'chat' | 'doc'
  docKind?: 'md' | 'code' | 'pdf'
  /** Files of its own anywhere (agents' session folders); folder-scoped sources have none. */
  files?: () => string[]
  /** Where those files are written, and which names there are its own (watched, so a change shows at once). */
  watch?: { dir: () => string; name: RegExp }
  /** A file under a workspace folder is one of its own. */
  matches?: (file: string) => boolean
  /** Its tree id prefix, so "was anything imported from here?" is a cheap question. */
  prefix: string
  /** A workspace file's tree id (the same whether it was read yet or not). */
  treeIdFor?: (file: string) => string
  /** Read a file in, or bring its tree up to date; how many events were written. */
  read: (store: Store, file: string) => { tree: string; changed: number }
  /** Edited here (the file is the source of truth): */
  write?: (file: string, anchor: string, text: string | null) => void
  insert?: (file: string, after: string | null, text: string) => void
  /** What a note typed after one of its parts becomes in the file (markdown: a timestamped section). */
  compose?: (text: string) => string
  /** The block a part's text lives in. */
  block?: 'text' | 'code'
}

const stamp = () => {
  const d = new Date(), p = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export const SOURCES: Source[] = [
  { adapter: 'claude-code', kind: 'chat', prefix: 'cc_', files: () => claudeCode.sessionFiles(), watch: { dir: claudeCode.defaultDir, name: /\.jsonl$/ },
    read: (store, f) => { const r = claudeCode.importClaudeCode(store, f); return { tree: r.tree, changed: r.added + (r.lines ? 1 : 0) } } },
  { adapter: 'codex', kind: 'chat', prefix: 'cx_', files: () => codex.sessionFiles(), watch: { dir: codex.defaultDir, name: /^rollout-.*\.jsonl$/ },
    read: (store, f) => { const r = codex.importCodex(store, f); return { tree: r.tree, changed: r.added + (r.lines ? 1 : 0) } } },
  { adapter: 'gemini', kind: 'chat', prefix: 'gm_', files: () => gemini.sessionFiles(), watch: { dir: gemini.defaultDir, name: /^session-.*\.jsonl?$/ },
    read: (store, f) => { const r = gemini.importGemini(store, f); return { tree: r.tree, changed: r.added } } },
  { adapter: markdown.ADAPTER, kind: 'doc', docKind: 'md', prefix: 'md_', matches: f => /\.md$/i.test(f), block: 'text', treeIdFor: markdown.treeIdFor,
    read: (store, f) => markdown.importMarkdown(store, f),
    write: markdown.writeSection, insert: markdown.insertSection,
    // a heading of its own, or a short first line followed by more, titles the section
    compose: text => {
      const t = text.trim(), h = t.match(/^#{1,6}\s+(.*)(?:\n([\s\S]*))?$/) ?? t.match(/^([^\n]{1,80})\n([\s\S]+)$/)
      return h ? `## ${stamp()} ${h[1]}\n${h[2] ?? ''}` : `## ${stamp()}\n${t}`
    } },
  { adapter: script.ADAPTER, kind: 'doc', docKind: 'code', prefix: 'sc_', matches: script.isScript, block: 'code', treeIdFor: script.treeIdFor,
    read: (store, f) => script.importScript(store, f),
    write: script.writeUnit, insert: script.insertUnit },
  { adapter: 'pdf', kind: 'doc', docKind: 'pdf', prefix: 'doc_', matches: f => /\.pdf$/i.test(f), treeIdFor: f => `doc_${createHash('sha256').update(f).digest('hex').slice(0, 16)}`,
    read: () => { throw new Error('a PDF is read by the browser (pdf.js)') } },
]

const BY = new Map(SOURCES.map(s => [s.adapter, s]))
export const sourceOf = (adapter?: string) => (adapter ? BY.get(adapter) : undefined)
/** The source a workspace file belongs to (markdown, a script, a PDF), if any. */
export const sourceForFile = (file: string) => SOURCES.find(s => s.matches?.(file))

/** A node's part, editable in its file: its source, file, anchor and current text; null if it isn't one. */
export function filePart(n: Node | undefined) {
  const src = sourceOf(n?.source?.adapter)
  if (!n || !src?.write || !n.source?.uri || typeof n.source.anchor !== 'string') return null
  const b = n.content.find(x => x.t === (src.block ?? 'text')) as { md?: string; src?: string } | undefined
  return { src, file: n.source.uri, anchor: n.source.anchor, text: (src.block === 'code' ? b?.src : b?.md) ?? '' }
}
