// ChatGPT data export: conversations.json (SPEC §1.4).
//
// Each conversation is a tree: `mapping` holds nodes with parent / children, edits and regenerations
// are sibling branches. Nodes without a message (the synthetic root) are pass-through. The whole
// conversation object is kept verbatim as a chunk, so export gives back the same JSON.
import { readFileSync } from 'node:fs'
import type { Block, Event, Node } from '../types.ts'
import type { Store } from '../store.ts'
import { importId } from '../ulid.ts'

export const FORMAT = 'chatgpt-conversation-json'
const ADAPTER = 'chatgpt'

export function importChatGPT(store: Store, file: string) {
  const data = JSON.parse(readFileSync(file, 'utf8'))
  const convs: any[] = Array.isArray(data) ? data : [data]
  return convs.map(c => importConversation(store, c, file))
}

const iso = (sec: number | null | undefined) => (sec == null ? undefined : new Date(sec * 1000).toISOString())

export function importConversation(store: Store, conv: any, file: string) {
  const cid: string = conv.conversation_id ?? conv.id
  const treeId = `cg_${cid}`
  const tree = store.hasTree(treeId) ? store.load(treeId) : null
  const now = new Date().toISOString()
  const events: Event[] = []

  const json = JSON.stringify(conv)
  const ref = store.putBlob(json)
  if (!tree) events.push({ e: 'tree', tree: { id: treeId, adapter: ADAPTER, uri: file, created: iso(conv.create_time) ?? now } })
  if (!tree?.chunks.some(c => c.ref === ref)) events.push({ e: 'chunk', format: FORMAT, ref, ts: now })

  const map: Record<string, any> = conv.mapping ?? {}
  const isNode = (k: string) => !!map[k]?.message
  const tsOf = new Map<string, { ts: string; inferred: boolean }>()
  // timestamps: own create_time, else the nearest ancestor's (marked inferred), else the conversation's
  const ts = (k: string): { ts: string; inferred: boolean } => {
    const hit = tsOf.get(k)
    if (hit) return hit
    const own = iso(map[k]?.message?.create_time)
    const r = own ? { ts: own, inferred: false }
      : { ts: map[k]?.parent ? ts(map[k].parent).ts : iso(conv.create_time) ?? now, inferred: true }
    tsOf.set(k, r)
    return r
  }
  const idOf = (k: string) => importId(ts(k).ts, ADAPTER, `${cid}/${k}`)
  const resolve = (k: string | null | undefined): string | undefined => {
    for (let hops = 0; k && hops < 100000; hops++) {
      if (isNode(k)) return idOf(k)
      k = map[k]?.parent
    }
    return undefined
  }

  let added = 0
  for (const k of Object.keys(map)) {
    if (!isNode(k)) continue
    const id = idOf(k)
    if (tree?.nodes.has(id)) continue
    const m = map[k].message
    const role = m.author?.role
    const { ts: t, inferred } = ts(k)
    const parent = resolve(map[k].parent)
    const node: Node = {
      id, parents: parent ? [parent] : [], ts: t,
      kind: role === 'tool' ? 'tool_result' : 'message',
      role: role === 'assistant' || role === 'system' || role === 'tool' ? role : 'user',
      content: content(m),
      raw: { format: FORMAT, ref, key: k },
      source: { adapter: ADAPTER, uri: file, anchor: `${cid}/${k}` },
    }
    if (role === 'assistant' || role === 'tool') {
      node.actor = { provider: 'openai', model: m.metadata?.model_slug, ...(role === 'tool' && m.author?.name ? { agent: m.author.name } : {}) }
    }
    const meta: Record<string, unknown> = {}
    if (inferred) meta.ts_inferred = true
    if (m.metadata?.is_visually_hidden_from_conversation) meta.hidden = true
    if (m.recipient && m.recipient !== 'all') meta.recipient = m.recipient
    if (k === conv.current_node) meta.current_leaf = true
    if (Object.keys(meta).length) node.meta = meta
    events.push({ e: 'node', node })
    added++
  }

  const title = conv.title as string | undefined
  if (title && title !== ((tree?.meta.title as string | undefined) ?? tree?.info.title)) events.push({ e: 'meta', id: treeId, ts: now, set: { title } })
  store.append(treeId, events)
  return { tree: treeId, added }
}

function content(m: any): Block[] {
  const c = m.content ?? {}
  const parts: any[] = c.parts ?? []
  switch (c.content_type) {
    case 'text':
      return parts.filter(p => typeof p === 'string' && p !== '').map(md => ({ t: 'text', md }))
    case 'multimodal_text':
      return parts.map((p): Block => typeof p === 'string' ? { t: 'text', md: p }
        : p?.content_type === 'image_asset_pointer' ? { t: 'text', md: `![image](${p.asset_pointer})` }   // file is in the export zip
        : { t: 'text', md: '```json\n' + JSON.stringify(p) + '\n```' })
    case 'code':
      if (m.recipient && m.recipient !== 'all') {   // a tool call (python, browser, canvas …)
        return [{ t: 'tool_use', name: m.recipient, input: c.text, id: m.id }]
      }
      return [{ t: 'code', lang: c.language ?? '', src: c.text ?? '' }]
    case 'execution_output':
      return [{ t: 'tool_result', for: m.metadata?.aggregate_result?.run_id ?? '', content: [{ t: 'text', md: c.text ?? '' }] }]
    case 'thoughts':
      return [{ t: 'thinking', text: (c.thoughts ?? []).map((x: any) => `${x.summary ?? ''}\n${x.content ?? ''}`.trim()).join('\n\n'), provider: 'openai' }]
    case 'reasoning_recap':
      return [{ t: 'thinking', text: c.content ?? '', provider: 'openai' }]
    default:
      if (typeof c.text === 'string') return [{ t: 'text', md: c.text }]
      return [{ t: 'text', md: '```json\n' + JSON.stringify(c) + '\n```' }]
  }
}
