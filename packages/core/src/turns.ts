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
  sticky?: { quote: string; dismissed?: boolean }
}

/** A sticky note's prompt: the passage quoted, then the question. */
export const stickyPrompt = (quote: string, question: string) => `${quote.trim().split('\n').map(l => `> ${l}`).join('\n')}\n\n${question}`
/** The question of a sticky note's prompt (the quote taken off). */
export const stickyQuestion = (md: string) => md.replace(/^(?:>[^\n]*\n)+\n?/, '').trim()

/** Claude Code continuing a conversation it did not write (§1.3 case 3): a new session whose first
 *  prompt is the conversation so far as a transcript, then the prompt. */
export const SEED_OPEN = '<prior-conversation>', SEED_CLOSE = '</prior-conversation>'
export const seedPrompt = (transcript: string, prompt: string) =>
  `${SEED_OPEN}\nThe conversation so far, from another model or edited by the user. Continue from it.\n\n${transcript.trim()}\n${SEED_CLOSE}\n\n${prompt}`
/** A seeded prompt split into the transcript it carried and the prompt itself (no seed: just the prompt). */
export function splitSeed(md: string): { seed?: string; prompt: string } {
  if (!md.startsWith(SEED_OPEN)) return { prompt: md }
  const end = md.lastIndexOf(SEED_CLOSE)
  if (end < 0) return { prompt: md }
  return { seed: md.slice(SEED_OPEN.length, end).trim(), prompt: md.slice(end + SEED_CLOSE.length).trim() }
}

export type Visual =
  | { k: 'image'; node: NodeId; blob: BlobRef; mime?: string }
  | { k: 'md'; node: NodeId; name: string; text: string }
  | { k: 'widget'; node: NodeId; i: number; title: string }
  | { k: 'file'; node: NodeId; name: string; blob: BlobRef }
  | { k: 'eq'; node: NodeId; tex: string }

/** Tools whose images are the agent looking (screenshots), not output worth previewing. */
const LOOKING = /screenshot|computer|browser|preview_|zoom|simulator|read_page|navigate/i
const isWidget = (name: string, input: unknown): input is { widget_code: string; title?: string } =>
  /show_widget$/.test(name) && !!input && typeof (input as { widget_code?: unknown }).widget_code === 'string'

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
  let answer = ''
  const walkImages = (n: Node, bs: Node['content'], via?: string) => {
    for (const b of bs) {
      if (b.t === 'image') {
        images.push(b.blob)
        if (!via || !LOOKING.test(via)) visuals.push({ k: 'image', node: n.id, blob: b.blob, mime: b.mime })
      } else if (b.t === 'tool_result') walkImages(n, b.content, toolName.get(b.for) ?? '?')
      else if (b.t === 'code' && b.outputs) walkImages(n, b.outputs)
      else if (b.t === 'file') visuals.push({ k: 'file', node: n.id, name: b.name, blob: b.blob })
    }
  }
  for (const n of ns) {
    if (n.actor?.model && n.actor.model !== '<synthetic>') models.add(n.actor.model)
    n.content.forEach((b, i) => {
      if (b.t !== 'tool_use') return
      tools++
      toolName.set(b.id, b.name)
      const input = b.input as Record<string, unknown> | null
      if (isWidget(b.name, input)) visuals.push({ k: 'widget', node: n.id, i, title: String(input.title ?? 'widget') })
      else if (/^(Write|create_file)$/.test(b.name) && input && typeof input.file_path === 'string' && /\.(md|markdown)$/i.test(input.file_path)
        && typeof input.content === 'string')
        visuals.push({ k: 'md', node: n.id, name: input.file_path.split('/').pop()!, text: clip(input.content, 1500) })
    })
    walkImages(n, n.content)
    if (n.role === 'assistant') {
      const txt = n.content.filter(b => b.t === 'text').map(b => (b as { md: string }).md).join('\n').trim()
      if (txt) answer = txt
      // display equations written in the answer (not trivial ones)
      for (const m of txt.matchAll(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g)) {
        const tex = (m[1] ?? m[2]).trim()
        if (tex.length >= 8 && tex.length <= 600) visuals.push({ k: 'eq', node: n.id, tex })
      }
    }
  }
  const sticky = first.meta?.sticky as Turn['sticky'] | undefined
  const kind: Turn['kind'] = first.kind === 'note' ? 'compact' : first.meta?.compact_summary ? 'compact'
    : isPrompt(first) ? 'prompt' : first.parents.length ? 'reply' : 'root'
  return {
    id: turnKey(tree.info.id, first.id), tree: tree.info.id, parent: null, ts: first.ts, last_ts: last.ts,
    first: first.id, last: last.id, nodes: ns.length,
    title: kind === 'compact' ? 'context compacted' : oneLine((sticky ? stickyQuestion(textOf(first)) : textOf(first)) || answer, 140),
    preview: clip(answer, 600),
    role: first.role ?? first.kind, models: [...models], images: images.slice(0, 4), visuals: dedupe(visuals).slice(0, 12), tools, kind,
    ...(sticky ? { sticky } : {}),
  }
}

function textOf(n: Node): string {
  return n.content.filter(b => b.t === 'text').map(b => (b as { md: string }).md).join('\n')
}

/** Strip harness noise (system reminders, command wrappers) and fold to one line. */
export function oneLine(s: string, max: number): string {
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').replace(/^<prior-conversation>[\s\S]*<\/prior-conversation>/, ' ')
    .replace(/<(command-name|command-message|command-args|local-command-stdout)>([\s\S]*?)<\/\1>/g, (_, tag, v) => tag === 'command-name' ? v : tag === 'command-args' ? v : ' ')
    .replace(/<[^>]{1,40}>/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')                       // markdown heading marks
    .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, '$2').replace(/(^|[\s(])[*_](?=\S)([^*_\n]*?\S)[*_](?=$|[\s).,;:!?])/g, '$1$2')   // emphasis marks
    .replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + '…' : s)

const dedupe = (vs: Visual[]) => {
  const seen = new Set<string>()
  return vs.filter(v => { const k = v.k === 'image' || v.k === 'file' ? v.blob : `${v.node}:${v.k}:${v.k === 'widget' ? v.i : v.k === 'eq' ? v.tex : v.name}`; return !seen.has(k) && !!seen.add(k) })
}
