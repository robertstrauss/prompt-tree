// Cards for the canvas (SPEC §4.2). A card is a *turn*: a user prompt and everything up to the next
// prompt, split wherever the tree branches. Pure: depends only on the loaded tree.
import type { BlobRef, Node, NodeId } from './types.ts'
import type { Tree } from './store.ts'

export interface Turn {
  id: string                 // `${tree}/${first}`: node ids repeat across trees (a fork copies its original's lines)
  tree: string
  parent: string | null      // parent turn
  ts: string                 // first node
  last_ts: string
  first: NodeId
  last: NodeId               // the node a click opens the chat at
  nodes: number
  title: string              // dense one-liner (until local-model summaries exist: the prompt's first line)
  preview: string            // the turn's final answer, shortened (shown on hover)
  role: string               // role of the first node
  models: string[]
  images: BlobRef[]
  /** Rich output worth previewing on the card: images, markdown files written, widgets shown. */
  visuals: Visual[]
  tools: number
  kind: 'prompt' | 'reply' | 'compact' | 'root'
  /** Set on the first turn of a session another agent started: how it was linked to its parent turn. */
  spawn?: 'agent' | 'cli' | 'cli?' | 'seed'
  /** A side question asked about a passage of the turn above (SPEC §3.1); dismissed: no longer shown
   *  beside the chat, but still a branch. */
  sticky?: { quote: string; dismissed?: boolean; kind?: 'ask' | 'note' }
  /** Started by the harness, not typed by a person: a task notification, a slash command or its
   *  output, an interruption marker (hidden unless "show automated events" is on). */
  auto?: boolean
  /** The first node's time was guessed on import (from neighbours), not recorded: drawn dimmer. */
  inferred?: boolean
  /** Who answered: an agent with sessions of its own ('claude-code', 'codex', 'gemini'), else the model. */
  agent?: string
  /** A shell command and its output (drawn like a terminal). */
  shell?: boolean
}

/** A sticky note's prompt: the passage quoted, then the question. */
export const stickyPrompt = (quote: string, question: string) => `${quote.trim().split('\n').map(l => `> ${l}`).join('\n')}\n\n${question}`
/** The question of a sticky note's prompt (the quote taken off). */
export const stickyQuestion = (md: string) => splitSeed(md).prompt.replace(/^(?:>[^\n]*\n)+\n?/, '').trim()
/** The passage a sticky note's prompt quotes ('' if none). */
export const stickyQuote = (md: string) => (splitSeed(md).prompt.match(/^(?:>[^\n]*\n)+/)?.[0] ?? '').split('\n').map(l => l.replace(/^> ?/, '')).join('\n').trim()

/** Claude Code continuing a conversation it did not write (§1.3 case 3): a new session whose first
 *  prompt is the conversation so far as a transcript, then the prompt. */
export const SEED_OPEN = '<prior-conversation>', SEED_CLOSE = '</prior-conversation>'
/** What an agent missed of a chat it takes part in, given with its next message (thread.ts). */
export const SINCE_OPEN = '<since-your-last-reply', SINCE_CLOSE = '</since-your-last-reply>'
/** `ref`: the node the prompt follows, when the new session is part of that chat (forest.ts joins them). */
export const seedPrompt = (transcript: string, prompt: string, intro = 'The conversation so far, from another model or edited by the user. Continue from it.', ref?: NodeId) =>
  `${ref ? `${SEED_OPEN.slice(0, -1)} ref="${ref}">` : SEED_OPEN}\n${intro}\n\n${(ref ? transcript.replaceAll(SEED_CLOSE, '<\\/prior-conversation>') : transcript).trim()}\n${SEED_CLOSE}\n\n${prompt}`
/** What a seed carried: a document (its title, pages, the page asked about), or a conversation. */
export function seedInfo(seed: string): { doc?: { title: string; pages?: number; page?: number; notebook: boolean } } {
  const m = seed.match(/^The (document|notebook) "([^\n]*)" \((?:[^\n]*?)(?:, (\d+) pages)?\), which the user is reading(?:; the question is about page (\d+))?/)
  return m ? { doc: { title: m[2], notebook: m[1] === 'notebook', ...(m[3] ? { pages: +m[3] } : {}), ...(m[4] ? { page: +m[4] } : {}) } } : {}
}
/** A seeded prompt split into the transcript it carried and the prompt itself (no seed: just the prompt). */
export function splitSeed(md: string): { seed?: string; prompt: string; ref?: NodeId } {
  const h = md.startsWith('<') ? /^<(prior-conversation|since-your-last-reply) ref="([^"\n]+)">/.exec(md) : null
  if (h) {                                          // (what it carries can't hold its closing tag: the first is the end)
    const close = `</${h[1]}>`, end = md.indexOf(close)
    if (end >= 0) return { seed: md.slice(h[0].length, end).trim(), prompt: md.slice(end + close.length).trim(), ref: h[2] }
  }
  if (!md.startsWith(SEED_OPEN)) return { prompt: md }
  const end = md.lastIndexOf(SEED_CLOSE)
  if (end < 0) return { prompt: md }
  return { seed: md.slice(SEED_OPEN.length, end).trim(), prompt: md.slice(end + SEED_CLOSE.length).trim() }
}

export type Visual =
  | { k: 'image'; node: NodeId; blob: BlobRef; mime?: string }
  | { k: 'md'; node: NodeId; name: string; text: string }
  | { k: 'widget'; node: NodeId; i: number; title: string; artifact?: boolean }
  | { k: 'file'; node: NodeId; name: string; blob: BlobRef }
  | { k: 'eq'; node: NodeId; tex: string }
  | { k: 'page'; node: NodeId; path: string; page: number; ar?: number }
  /** a chart, diagram or html widget drawn from source: a fenced block or a pt-render call */
  | { k: 'fence'; node: NodeId; lang: string; src: string }
  | { k: 'table'; node: NodeId; md: string }
  | { k: 'code'; node: NodeId; lang: string; src: string }

const DRAWN = new Set(['mermaid', 'vega-lite', 'vega', 'html-widget'])
/** pt-render's tools under any MCP prefix (SPEC §2.5). */
const renderTool = (name: string) => name.match(/(?:^|__)(show_chart|show_table|show_math|show_diagram|run_and_show)$/)?.[1]
const cellOf = (v: unknown) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/\|/g, '\\|').replace(/\n/g, ' ')
export function tableMd(columns: unknown[], rows: unknown[]): string {
  return [`| ${columns.map(cellOf).join(' | ')} |`, `|${columns.map(() => ' --- |').join('')}`,
    ...rows.slice(0, 40).map(r => `| ${(Array.isArray(r) ? r : columns.map(c => (r as Record<string, unknown>)?.[String(c)])).map(cellOf).join(' | ')} |`)].join('\n')
}
/** Fenced blocks and tables written in a message, outside code fences. */
function blocksIn(md: string): { fences: { lang: string; src: string }[]; tables: string[] } {
  const fences: { lang: string; src: string }[] = [], tables: string[] = []
  const lines = md.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const f = lines[i].match(/^\s*(`{3,}|~{3,})\s*([\w-]*)/)
    if (f) {
      const close = new RegExp(`^\\s*${f[1][0] === '`' ? '`' : '~'}{${f[1].length},}\\s*$`)
      let j = i + 1
      while (j < lines.length && !close.test(lines[j])) j++
      const src = lines.slice(i + 1, j).join('\n')
      if (src.trim()) fences.push({ lang: f[2].toLowerCase(), src })
      i = j
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(lines[i]) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? '')) {
      let j = i + 2
      while (j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j])) j++
      tables.push(lines.slice(i, j).join('\n'))
      i = j - 1
    }
  }
  return { fences, tables }
}

/** Tools whose images are the agent looking (screenshots), not output worth previewing. */
const LOOKING = /screenshot|computer|browser|preview_|zoom|simulator|read_page|navigate/i
/** A page an agent made: a widget (show_widget's code), or an artifact it published (Claude's artifacts:
 *  publish_version carries the whole page; publish_files names files on disk, index.html among them). */
export interface WebPage { kind: 'widget' | 'artifact'; title: string; html?: string; file?: string; slug?: string }
export function pageOf(name: string, input: unknown): WebPage | undefined {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  if (/show_widget$/.test(name) && typeof o.widget_code === 'string') return { kind: 'widget', title: String(o.title ?? 'widget'), html: o.widget_code }
  if (!/__claude-artifacts__publish_(version|files)$/.test(name)) return undefined
  const title = String(o.title ?? 'artifact'), slug = typeof o.slug === 'string' ? o.slug : undefined
  if (typeof o.content === 'string') return { kind: 'artifact', title, html: o.content, slug }
  const files = Array.isArray(o.files) ? o.files as { as?: string; path?: string }[] : []
  const index = files.find(f => f?.as === 'index.html' && typeof f.path === 'string')
  return { kind: 'artifact', title, file: index?.path, slug }
}
const isWidget = (name: string, input: unknown): input is { widget_code: string; title?: string } => pageOf(name, input)?.kind === 'widget'

/** Harness-written prompts: the text is only tagged elements (`<task-notification>…`, `<command-name>…`,
 *  `<local-command-stdout>…`; a slash command without a request after it), or one of the fixed markers. A person's prompt quoting a tag still has
 *  prose around it. */
export function isAutomated(md: string): boolean {
  const s = md.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  if (!s) return false
  if (/^\[Request interrupted by user[^\]]*\]$/.test(s) || /^Caveat: The messages below were generated by the user while running local commands/.test(s)) return true
  // a slash command with words after it is a prompt of the user's (`/init focus on the API`)
  const args = s.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? ''
  if ((args.match(/\p{L}{2,}/gu)?.length ?? 0) >= 2) return false
  const rest = s.replace(/<([a-z][\w-]{1,40})(\s[^>]*)?>[\s\S]*?<\/\1>/g, '').trim()
  return rest.length === 0 && s.startsWith('<')
}

export const turnKey = (tree: string, first: NodeId) => `${tree}/${first}`

const isPrompt = (n: Node) => n.role === 'user' && n.kind === 'message' && !n.meta?.is_meta && !n.meta?.compact_summary   // the summary joins its boundary's card

export function turns(tree: Tree): Turn[] { return turnIndex(tree).turns }

/** Turns, plus which turn each node is in. */
export function turnIndex(tree: Tree): { turns: Turn[]; turnOf: Map<NodeId, string> } {
  const starts = new Set<NodeId>(tree.roots)
  for (const [, kids] of tree.children) if (kids.length > 1) kids.forEach(k => starts.add(k))
  for (const n of tree.nodes.values()) if (isPrompt(n) || n.kind === 'note') starts.add(n.id)

  const turnOf = new Map<NodeId, string>()
  const out: Turn[] = []
  for (const s of starts) {
    const ns: Node[] = []
    for (let n = tree.nodes.get(s); n; ) {
      ns.push(n)
      turnOf.set(n.id, s)
      const kids = tree.children.get(n.id) ?? []
      if (kids.length !== 1 || starts.has(kids[0])) break
      n = tree.nodes.get(kids[0])
    }
    out.push(build(tree, ns))
  }
  for (const t of out) {
    const p = tree.nodes.get(t.first)!.parents[0]
    const pt = p ? turnOf.get(p) : undefined
    t.parent = pt ? turnKey(tree.info.id, pt) : null
  }
  out.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1))
  const keyed = new Map<NodeId, string>()
  for (const [n, s] of turnOf) keyed.set(n, turnKey(tree.info.id, s))
  return { turns: out, turnOf: keyed }
}

function build(tree: Tree, ns: Node[]): Turn {
  const first = ns[0], last = ns[ns.length - 1]
  const models = new Set<string>()
  const images: BlobRef[] = []
  const visuals: Visual[] = []
  const toolName = new Map<string, string>()
  let tools = 0
  let answer = '', said = ''
  const walkImages = (n: Node, bs: Node['content'], via?: string) => {
    for (const b of bs) {
      if (b.t === 'image') {
        images.push(b.blob)
        if (!via || !LOOKING.test(via)) visuals.push({ k: 'image', node: n.id, blob: b.blob, mime: b.mime })
      } else if (b.t === 'tool_result') walkImages(n, b.content, toolName.get(b.for) ?? '?')
      else if (b.t === 'code' && b.outputs) walkImages(n, b.outputs)
      else if (b.t === 'file') visuals.push({ k: 'file', node: n.id, name: b.name, blob: b.blob })
      else if (b.t === 'page') visuals.push({ k: 'page', node: n.id, path: b.path, page: b.page, ...(b.ar ? { ar: b.ar } : {}) })
    }
  }
  for (const n of ns) {
    if (n.actor?.model && n.actor.model !== '<synthetic>') models.add(n.actor.model)
    n.content.forEach((b, i) => {
      if (b.t !== 'tool_use') return
      tools++
      toolName.set(b.id, b.name)
      const input = b.input as Record<string, unknown> | null
      const rt = renderTool(b.name)
      const pg = pageOf(b.name, input)
      if (pg && (pg.html || pg.file)) visuals.push({ k: 'widget', node: n.id, i, title: pg.title, ...(pg.kind === 'artifact' ? { artifact: true } : {}) })
      else if (rt && input) {
        if (rt === 'show_chart' && input.vega_lite_spec && typeof input.vega_lite_spec === 'object') visuals.push({ k: 'fence', node: n.id, lang: 'vega-lite', src: JSON.stringify(input.vega_lite_spec) })
        else if (rt === 'show_diagram' && typeof input.mermaid === 'string') visuals.push({ k: 'fence', node: n.id, lang: 'mermaid', src: input.mermaid })
        else if (rt === 'show_math' && typeof input.latex === 'string') visuals.push({ k: 'eq', node: n.id, tex: input.latex.trim() })
        else if (rt === 'show_table' && Array.isArray(input.columns) && Array.isArray(input.rows)) visuals.push({ k: 'table', node: n.id, md: tableMd(input.columns, input.rows) })
        else if (rt === 'run_and_show' && typeof input.code === 'string') visuals.push({ k: 'code', node: n.id, lang: String(input.runtime ?? ''), src: clip(input.code, 1500) })
      }
      else if (/^(Write|create_file)$/.test(b.name) && input && typeof input.file_path === 'string' && /\.(md|markdown)$/i.test(input.file_path)
        && typeof input.content === 'string')
        visuals.push({ k: 'md', node: n.id, name: input.file_path.split('/').pop()!, text: clip(input.content, 1500) })
    })
    walkImages(n, n.content)
    if (n.source?.adapter === 'script') {                // a script's part: its first lines (the signature, the docstring)
      const c = n.content.find(b => b.t === 'code') as { lang?: string; src: string } | undefined
      if (c) visuals.push({ k: 'code', node: n.id, lang: c.lang ?? '', src: scriptHead(c.src) })
    }
    if (n.role === 'assistant') {
      const txt = n.content.filter(b => b.t === 'text').map(b => (b as { md: string }).md).join('\n').trim()
      if (txt) { answer = txt; said += txt + '\n' }
      const { fences, tables } = blocksIn(txt)
      for (const f of fences) visuals.push(DRAWN.has(f.lang) ? { k: 'fence', node: n.id, lang: f.lang, src: f.src } : { k: 'code', node: n.id, lang: f.lang, src: clip(f.src, 1500) })
      for (const t of tables) visuals.push({ k: 'table', node: n.id, md: clip(t, 3000) })
      // display equations written in the answer (not trivial ones)
      for (const m of txt.matchAll(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g)) {
        const tex = (m[1] ?? m[2]).trim()
        if (tex.length >= 8 && tex.length <= 600) visuals.push({ k: 'eq', node: n.id, tex })
      }
    }
  }
  // a markdown file written is previewed only when the answer links or names it
  const named = (v: Visual) => v.k !== 'md' || said.includes(v.name)
  const sticky = first.meta?.sticky as Turn['sticky'] | undefined
  const page = first.content.find(b => b.t === 'page') as { page: number; of: number } | undefined
  const rep = ns.findLast(n => n.role === 'assistant' && n.actor && n.actor.agent !== 'edit' && n.actor.model !== '<synthetic>')?.actor
  const kind: Turn['kind'] = first.kind === 'note' ? 'compact' : first.meta?.compact_summary ? 'compact'
    : isPrompt(first) ? 'prompt' : first.parents.length ? 'reply' : 'root'
  return {
    id: turnKey(tree.info.id, first.id), tree: tree.info.id, parent: null, ts: first.ts, last_ts: last.ts,
    first: first.id, last: last.id, nodes: ns.length,
    title: kind === 'compact' ? 'context compacted' : first.source?.adapter === 'script' ? scriptTitle(first) : first.source?.adapter === 'markdown' ? oneLine(sectionTitle(textOf(first)), 140) : page ? oneLine(`p. ${page.page} · ${textOf(first) || 'no text'}`, 140) : oneLine((sticky ? stickyQuestion(textOf(first)) : splitSeed(textOf(first)).prompt) || commandOf(first) || answer, 140),
    preview: clip(answer, 600),
    role: first.role ?? first.kind, models: [...models], images: images.slice(0, 4), visuals: dedupe(visuals.filter(named)).slice(0, 12), tools, kind,
    ...(sticky ? { sticky } : {}),
    ...(rep?.agent ?? rep?.model ? { agent: rep!.agent ?? rep!.model } : {}),
    ...(first.meta?.ts_inferred ? { inferred: true } : {}),
    ...(first.actor?.agent === 'shell' ? { shell: true } : {}),
    ...((kind === 'prompt' && isAutomated(splitSeed(textOf(first)).prompt)) || ns.every(n => n.role === 'system') ? { auto: true } : {}),   // (an agent's own setup: Codex's instructions)
  }
}

/** A notebook section's title: its heading without the marks and the time (the card shows the time). */
const sectionTitle = (md: string) => {
  const [head, ...rest] = md.split('\n')
  const t = head.replace(/^#{1,6}\s+/, '').replace(/^\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?(?:\s*[-–—:|·]\s*|\s+|$)/, '').trim()
  return t || rest.find(l => l.trim() && !/^\s*<!--/.test(l)) || head
}

/** A shell turn's command, as typed (`$ ls -la`). */
const commandOf = (n: Node) => { const c = n.actor?.agent === 'shell' && n.content.find(b => b.t === 'code'); return c ? `$ ${(c as { src: string }).src}` : '' }

function textOf(n: Node): string {
  return n.content.filter(b => b.t === 'text').map(b => (b as { md: string }).md).join('\n')
}

/** Strip harness noise (system reminders, command wrappers) and fold to one line. */
const HTML_TAG = /^(a|b|i|u|s|em|strong|code|kbd|sub|sup|span|div|p|br|img|details|summary|pre|mark|small|table|tr|td|th|ul|ol|li|h[1-6])$/i
export function oneLine(s: string, max: number): string {
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').replace(/^[\s\S]*$/, m => splitSeed(m).prompt)
    .replace(/<(command-name|command-message|command-args|local-command-stdout)>([\s\S]*?)<\/\1>/g, (_, tag, v) => tag === 'command-name' ? v : tag === 'command-args' ? v : ' ')
  // structured input (<skill_info>…</skill_info>) is not what the message says: left out of the title,
  // unless it is all there is (then its tags' names); tags in `code` stay as written
  const code: string[] = []
  s = s.replace(/`[^`\n]+`/g, m => `\u0000${code.push(m) - 1}\u0000`)
  const blocks = /<([A-Za-z][\w.:-]*)(?:\s[^<>]*)?>[\s\S]*?<\/\1>/g
  const names = [...s.matchAll(blocks)].map(m => m[1]).filter(n => !HTML_TAG.test(n))
  const rest = s.replace(blocks, (m, n: string) => (HTML_TAG.test(n) ? m : ' '))
  s = (rest.replace(/<[^>]{1,40}>/g, ' ').trim() ? rest : names.join(' '))
  s = s.replace(/<[^>]{1,40}>/g, ' ').replace(/\u0000(\d+)\u0000/g, (_, i) => code[+i])
    .replace(/^#{1,6}\s+/gm, '')                       // markdown heading marks
    .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, '$2').replace(/(^|[\s(])[*_](?=\S)([^*_\n]*?\S)[*_](?=$|[\s).,;:!?])/g, '$1$2')   // emphasis marks
    .replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + '…' : s)

const dedupe = (vs: Visual[]) => {
  const seen = new Set<string>()
  return vs.filter(v => { const k = v.k === 'image' || v.k === 'file' ? v.blob : `${v.node}:${v.k}:${v.k === 'widget' ? v.i : v.k === 'eq' ? v.tex : v.k === 'page' ? v.page : v.k === 'fence' || v.k === 'code' ? v.src : v.k === 'table' ? v.md : v.name}`; return !seen.has(k) && !!seen.add(k) })
}

/** A script part's title: what it defines (its first line that is not a comment or decorator), else its first line. */
function scriptTitle(n: Node): string {
  const src = (n.content.find(b => b.t === 'code') as { src: string } | undefined)?.src ?? ''
  const lines = src.split('\n').map(l => l.trim()).filter(Boolean)
  // the code's own lines: no comments, decorators or a docstring (a module's code starts after its docstring)
  let inDoc = false
  const sig = lines.find(l => {
    if (inDoc) { if (/(\"\"\"|''')/.test(l)) inDoc = false; return false }
    if (/^[rRbBuU]?(\"\"\"|''')/.test(l)) { const q = l.match(/\"\"\"|'''/)![0]; inDoc = !(l.length > 3 + (l.indexOf(q)) && l.slice(l.indexOf(q) + 3).includes(q)); return false }
    return !/^(#|\/\/|\/\*|\*|--|%|@|\[\[|#\[)/.test(l)
  }) ?? lines[0] ?? ''
  return sig.replace(/\s*[{:]\s*$/, '').replace(/\s+/g, ' ').slice(0, 140)     // as written: not oneLine, whose markdown cleaning eats __name__
}
/** A script part's first lines, for its card: up to its signature's end and its docstring (or the
 *  comments above it), at most 9 lines. */
export function scriptHead(src: string): string {
  const lines = src.replace(/\s+$/, '').split('\n')
  let end = Math.min(lines.length, 6)
  const doc = lines.findIndex((l, i) => i < 6 && /^\s*(\"\"\"|''')/.test(l))
  if (doc >= 0) {
    const q = lines[doc].trim().slice(0, 3)
    let k = doc
    if (!(lines[doc].trim().length > 3 && lines[doc].trim().endsWith(q))) { k++; while (k < lines.length && !lines[k].includes(q)) k++ }
    end = Math.max(end, Math.min(k + 1, 9))
  }
  return lines.slice(0, end).join('\n')
}
