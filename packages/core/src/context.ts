// context(n) = the path root → n (SPEC §1.3), and its conversion for a target.
import type { Block, ContextTransform, Node, NodeId } from './types.ts'
import type { Tree } from './store.ts'
import type { Store } from './store.ts'
import { splitSeed } from './turns.ts'
import { clipMiddle, shellText } from './thread.ts'

/** The path from the root (or the latest compaction) to `id`. Follows the first parent. */
export function path(tree: Tree, id: NodeId): Node[] {
  const out: Node[] = []
  const seen = new Set<NodeId>()
  let n = tree.nodes.get(id)
  if (!n) throw new Error(`no node ${id} in ${tree.info.id}`)
  while (n && !seen.has(n.id)) {
    seen.add(n.id)
    out.push(n)
    if ((n.meta?.context_transform as ContextTransform | undefined)?.type === 'compact') break
    n = n.parents.length ? tree.nodes.get(n.parents[0]) : undefined
  }
  return out.reverse()
}

/** The full ancestry, ignoring compaction (what the canvas draws). */
export function ancestry(tree: Tree, id: NodeId): Node[] {
  const out: Node[] = []
  const seen = new Set<NodeId>()
  for (let n = tree.nodes.get(id); n && !seen.has(n.id); n = tree.nodes.get(n.parents[0] ?? '')) { seen.add(n.id); out.push(n) }
  return out.reverse()
}

// ---- seeded transcript (§1.3 case 3) -----------------------------------------------------------

/** At most `max` characters, if given: tool calls and results are shortened first, then the oldest turns
 *  left out (a compaction the path begins with stays), and it says so. */
export function transcript(nodes: Node[], max = Infinity): string {
  const full = nodes.map(n => section(n))
  const len = (xs: string[]) => xs.reduce((s, x) => s + x.length + 1, 0)
  if (len(full) <= max) return full.join('\n')
  const slim = nodes.map((n, i) => (n.content.some(b => b.t === 'tool_use' || b.t === 'tool_result' || b.t === 'thinking') ? section(n, 500) : full[i]))
  const note = '[tool calls and results shortened to fit]\n'
  if (len(slim) + note.length <= max) return note + slim.join('\n')
  const head = nodes.findIndex(n => n.kind !== 'note' && !n.meta?.compact_summary), keep = Math.max(0, head)
  let size = len(slim.slice(0, keep)), i = slim.length
  while (i > keep && size + slim[i - 1].length + 1 < max) size += slim[--i].length + 1
  if (i === slim.length && i > keep) { i--; slim[i] = clipMiddle(slim[i], Math.max(2000, max - size)) }
  return [note, ...slim.slice(0, keep), ...(i > keep ? [`[${i - keep} earlier messages left out to fit]\n`] : []), ...slim.slice(i)].join('\n')
}

function section(n: Node, clip?: number): string {
  const out: string[] = []
  const who = n.role === 'assistant' ? `assistant${n.actor?.model ? ` (${n.actor.model})` : ''}` : n.actor?.agent === 'shell' ? 'command the user ran' : n.actor?.agent === 'editor' || n.kind === 'note' ? 'note' : n.role ?? n.kind
  out.push(`### ${who} · ${n.ts}`)
  const s = n.actor?.agent === 'shell' ? shellText(n) : blocksText(clip ? n.content.filter(b => b.t !== 'thinking') : n.content)
  out.push(clip && n.content.some(b => b.t === 'tool_use' || b.t === 'tool_result') ? clipMiddle(s, clip) : s)
  out.push('')
  return out.join('\n')
}

/** A message's own text: not the part of this chat it was handed (that is in the path already). */
const own = (md: string) => { const s = splitSeed(md); return s.ref ? s.prompt : md }
/** Code and, if it was run, its output. */
const codeText = (b: Extract<Block, { t: 'code' }>) => {
  const out = (b.outputs ?? []).map(o => (o.t === 'text' ? o.md : '')).join('\n').trimEnd()
  return '```' + b.lang + '\n' + b.src + '\n```' + (out ? `\nOutput:\n\`\`\`\n${clipMiddle(out, 20_000)}\n\`\`\`` : '')
}

function blocksText(bs: Block[]): string {
  return bs.map(b => {
    switch (b.t) {
      case 'text': return own(b.md)
      case 'code': return codeText(b)
      case 'thinking': return b.text ? `<thinking>\n${b.text}\n</thinking>` : '<thinking redacted/>'
      case 'tool_use': return `→ ${b.name}(${typeof b.input === 'string' ? b.input : JSON.stringify(b.input)})`
      case 'tool_result': return `← ${b.is_error ? 'error: ' : ''}${blocksText(b.content)}`
      case 'image': return `[image ${b.blob.slice(0, 12)}]`
      case 'file': return `[file ${b.name}]`
      case 'page': return `[page ${b.page} of ${b.of}, ${b.path}]`
    }
  }).join('\n')
}

const ranText = (n: Node) => `<shell_command>\n${shellText(n)}\n</shell_command>`

// ---- message replay (§1.3 case 2) --------------------------------------------------------------

export interface Replay<M> { system?: string; messages: M[]; transform: ContextTransform }

/** Anthropic Messages API format. Consecutive same-role nodes merge into one message. */
export function toAnthropic(store: Store, nodes: Node[], target = 'anthropic'): Replay<{ role: 'user' | 'assistant'; content: any[] }> {
  const changes = new Set<string>()
  const system: string[] = []
  const messages: { role: 'user' | 'assistant'; content: any[] }[] = []
  const foreignTools = new Set<string>()
  for (const n of nodes) {
    if (n.kind === 'note') { if (n.meta?.context_transform) changes.add('compaction boundary: earlier turns not sent'); continue }
    if (n.role === 'system') { system.push(blocksText(n.content)); continue }
    const role = n.role === 'assistant' ? 'assistant' : 'user'
    const content: any[] = []
    for (const b of n.content) {
      switch (b.t) {
        case 'text': if (own(b.md)) content.push({ type: 'text', text: own(b.md) }); break
        case 'code': content.push({ type: 'text', text: n.actor?.agent === 'shell' ? ranText(n) : codeText(b) }); break
        case 'thinking':
          // signed thinking can only go back to the same provider, and only with its signature
          changes.add(`dropped ${b.provider} thinking`); break
        case 'image': content.push({ type: 'image', source: { type: 'base64', media_type: b.mime ?? 'image/png', data: store.getBlob(b.blob).toString('base64') } }); break
        case 'file': content.push({ type: 'text', text: `[file ${b.name} (${b.mime})]` }); changes.add('files sent as names'); break
        case 'page': content.push({ type: 'text', text: `[page ${b.page} of ${b.of}, ${b.path}]` }); break
        case 'tool_use':
          if (n.actor?.provider === 'anthropic') content.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input })
          else { content.push({ type: 'text', text: `→ ${b.name}(${JSON.stringify(b.input)})` }); foreignTools.add(b.id) ; changes.add(`${n.actor?.provider} tool calls as text`) }
          break
        case 'tool_result':
          if (foreignTools.has(b.for) || n.kind !== 'tool_result') content.push({ type: 'text', text: `← ${blocksText(b.content)}` })
          else content.push({ type: 'tool_result', tool_use_id: b.for, content: b.content.map(x => x.t === 'text' ? { type: 'text', text: x.md } : { type: 'text', text: blocksText([x]) }), ...(b.is_error ? { is_error: true } : {}) })
          break
      }
    }
    if (!content.length) continue
    const last = messages.at(-1)
    if (last?.role === role) last.content.push(...content)
    else messages.push({ role, content })
  }
  // the API rejects a tool_use without a tool_result in the next message; logs can lack one (a call
  // cancelled mid-batch), so say so explicitly instead of sending an invalid request
  messages.forEach((m, i) => {
    if (m.role !== 'assistant' || i === messages.length - 1) return
    const next = messages[i + 1]
    const answered = new Set(next.content.filter(c => c.type === 'tool_result').map(c => c.tool_use_id))
    const missing = m.content.filter(c => c.type === 'tool_use' && !answered.has(c.id))
    if (!missing.length) return
    next.content.unshift(...missing.map(c => ({ type: 'tool_result', tool_use_id: c.id, content: [{ type: 'text', text: '[no result recorded]' }], is_error: true })))
    changes.add('missing tool results filled in')
  })
  return { ...(system.length ? { system: system.join('\n\n') } : {}), messages, transform: { type: 'replay', target, changes: [...changes] } }
}

/** OpenAI-compatible chat format (for local models and other APIs). Tool traffic becomes text. */
export function toOpenAI(store: Store, nodes: Node[], target = 'openai-compatible'): Replay<{ role: string; content: string | any[] }> {
  const changes = new Set<string>()
  const messages: { role: string; content: string | any[] }[] = []
  for (const n of nodes) {
    if (n.kind === 'note') { if (n.meta?.context_transform) changes.add('compaction boundary: earlier turns not sent'); continue }
    const role = n.role === 'assistant' ? 'assistant' : n.role === 'system' ? 'system' : 'user'
    const parts: any[] = []
    for (const b of n.content) {
      if (b.t === 'thinking') { changes.add(`dropped ${b.provider} thinking`); continue }
      if (b.t === 'image') { parts.push({ type: 'image_url', image_url: { url: `data:${b.mime ?? 'image/png'};base64,${store.getBlob(b.blob).toString('base64')}` } }); continue }
      if (b.t === 'tool_use' || b.t === 'tool_result') changes.add('tool calls as text')
      const s = b.t === 'code' && n.actor?.agent === 'shell' ? ranText(n) : blocksText([b])
      if (s) parts.push({ type: 'text', text: s })
    }
    if (!parts.length) continue
    const last = messages.at(-1)
    if (last?.role === role && Array.isArray(last.content)) last.content.push(...parts)
    else messages.push({ role, content: parts })
  }
  for (const m of messages) if (Array.isArray(m.content) && m.content.every(p => p.type === 'text')) m.content = m.content.map(p => p.text).join('\n\n')
  return { messages, transform: { type: 'replay', target, changes: [...changes] } }
}
