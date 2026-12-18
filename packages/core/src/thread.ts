// One chat, several agents (SPEC §15.ae). An agent with sessions of its own (Claude Code, Codex, Gemini)
// is handed what it missed inside the user's next message, in tags: the other models' replies, the
// commands run and the notes written since its last reply. That message opens with the id of the node it
// follows in the chat (`ref`), so the chat's order is written in the session files themselves: read in
// again, from any agent, they join into one line (forest.ts), and the tags are never shown (splitSeed).
import type { Block, Node, NodeId } from './types.ts'
import { familyOf } from './forest.ts'
import { SINCE_CLOSE, SINCE_OPEN, splitSeed } from './turns.ts'

const NAMES: Record<string, string> = { anthropic: 'claude', openai: 'gpt', google: 'gemini', meta: 'llama' }
/** The tag a model's replies go in: `qwen_response`, `claude_response`, `codex_response`. */
export function replyTag(n: Node): string {
  const a = n.actor
  if (a?.agent === 'edit') return 'edited_response'
  if (a?.agent === 'codex') return 'codex_response'
  const f = familyOf(a?.model, a?.provider)
  const name = f ? NAMES[f] ?? f : (a?.model ?? 'model').split('/').pop()!.toLowerCase().match(/^[a-z][a-z0-9]*/)?.[0] ?? 'model'
  return `${name}_response`
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[… ${s.length - n} more characters]` : s)
/** The end of an output says most (the error, the result): both ends are kept, the middle goes. */
export const clipMiddle = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.floor(n * 0.3))}\n[… ${s.length - n} characters left out …]\n${s.slice(-Math.ceil(n * 0.7))}` : s)
// a closing tag of the envelope inside what it carries would end it early
const inert = (s: string) => s.replaceAll(SINCE_CLOSE, SINCE_CLOSE.replace('</', '<\\/'))
const attr = (k: string, v: unknown) => (v === undefined || v === null || v === '' ? '' : ` ${k}="${String(v).replace(/"/g, "'").replace(/\n/g, ' ')}"`)

/** A command run in the chat's shell: what was typed and what came out. */
export function shellText(n: Node, max = 20_000): string {
  const c = n.content.find(b => b.t === 'code') as Extract<Block, { t: 'code' }> | undefined
  const out = (c?.outputs ?? []).map(o => (o.t === 'text' ? o.md : '')).join('\n').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trimEnd()   // (its colours are for the screen)
  return `$ ${c?.src ?? ''}${out ? `\n${clipMiddle(out, max)}` : ''}${n.meta?.exit ? `\n[exit ${n.meta.exit}]` : ''}`
}
const isShell = (n: Node) => n.actor?.agent === 'shell'
const isNote = (n: Node) => n.actor?.agent === 'editor'

/** Turns an agent did not see, as tagged text, oldest first; the oldest left out past `max` characters. */
export function tagged(nodes: Node[], max = 200_000, updated = false): string {
  const parts: { key: string; open: string; tag: string; body: string[] }[] = []
  const add = (tag: string, open: string, body: string, key = '') => {
    if (!body.trim()) return
    const last = parts.at(-1)
    if (key && last?.key === key) last.body.push(body)
    else parts.push({ key, open, tag, body: [body] })
  }
  const u = updated ? 'updated_' : ''
  for (const n of nodes) {
    if (n.kind === 'note' || n.role === 'system' || n.meta?.is_meta) continue
    if (isShell(n)) { add(`${u}shell_command`, attr('cwd', n.meta?.cwd), shellText(n)); continue }
    const text = n.content.map(b => {
      switch (b.t) {
        case 'text': return splitSeed(b.md).prompt.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
        case 'code': return '```' + b.lang + '\n' + b.src + '\n```'
        case 'tool_use': return `→ ${b.name} ${clip(typeof b.input === 'string' ? b.input : JSON.stringify(b.input), 400)}`
        case 'tool_result': return `← ${clip(b.content.map(x => (x.t === 'text' ? x.md : `[${x.t}]`)).join('\n'), 600)}`
        case 'image': return '[image]'
        case 'file': return `[file ${b.name}]`
        case 'page': return `[page ${b.page} of ${b.of}, ${b.path}]`
        default: return ''                          // (another model's thinking is its own)
      }
    }).filter(Boolean).join('\n')
    if (isNote(n)) add(`${u}note`, '', text)
    else if (n.role === 'user' && n.kind === 'message') add('user_message', '', text)
    else { const t = replyTag(n), m = n.actor?.model; add(t, attr('model', m), text, `${t} ${m ?? ''}`) }
  }
  const out: string[] = []
  let size = 0, left = parts.length
  for (; left > 0; left--) {
    const p = parts[left - 1], s = `<${p.tag}${p.open}>\n${p.body.join('\n')}\n</${p.tag}>`
    if (size + s.length > max && out.length) break
    out.unshift(size + s.length > max ? clipMiddle(s, max) : s); size += s.length
  }
  return `${left ? `[${left} earlier messages left out for length]\n\n` : ''}${out.join('\n\n')}`
}

/** The user's next message to an agent whose session goes on: what it missed (`since`), what it saw that
 *  was rewritten after (`updates`), then the message. `ref`: the node the message follows in the chat. */
export function catchUp(ref: NodeId, since: Node[], updates: Node[], prompt: string, max?: number): string {
  const a = tagged(updates, 60_000, true), b = tagged(since, max)
  if (!since.length && !a) return prompt
  return `${SINCE_OPEN} ref="${ref}">\n${inert([
    'This chat went on since your last reply: other models answered in it, or the user ran commands or wrote notes. It is given here as context, oldest first. The user\'s new message to you comes after it.',
    a && `Changed by the user since you saw it (use these versions):\n\n${a}`, b].filter(Boolean).join('\n\n'))}\n${SINCE_CLOSE}\n\n${prompt}`
}

/** Where an agent can pick a chat up. `at`: the last node of its own session on the way to `n`; `since`:
 *  what came after it there; `updates`: notes and commands it was given that were rewritten since. */
export function pickUp(anc: Node[], native: (n: Node) => boolean): { at: Node; since: Node[]; updates: Node[]; stale: boolean } | null {
  const own = (n: Node) => native(n) && n.role !== 'system'
  let i = anc.length - 1
  while (i >= 0 && !own(anc[i])) i--
  if (i < 0) return null
  // told about when its last prompt was sent: a rewrite while it answered is news to it too
  let k = i
  while (k > 0 && !(native(anc[k]) && anc[k].role === 'user' && anc[k].kind === 'message')) k--
  const told = anc[k].ts
  const since = anc.slice(i + 1).filter(n => !(native(n) && n.role === 'system'))
  const updates = anc.slice(0, i).filter(n => (isShell(n) || isNote(n)) && (n.ts > told || (typeof n.meta?.rewritten === 'string' && n.meta.rewritten > told)))
  // compacted since, by another agent: a new session given that compaction is shorter than this one
  // with its old context and everything since (which it would only have to compact again)
  const stale = since.some(n => (n.meta?.context_transform as { type?: string } | undefined)?.type === 'compact' || !!n.meta?.compact_summary)
  return { at: anc[i], since, updates, stale }
}
