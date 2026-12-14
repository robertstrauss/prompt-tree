// Local models (SPEC §1.3 case 2, §2.2): any OpenAI-compatible endpoint on its default port (Ollama,
// LM Studio, llama.cpp / mlx servers, or PT_OPENAI_BASE), and keyed OpenAI-compatible APIs (OpenAI,
// OpenRouter; keys from the environment or prompt-tree's keychain items, see keys.ts). The path to the turn is replayed as messages
// (toOpenAI); the prompt and the reply are written to the store as new nodes under that turn, so a reply
// is always a branch of the tree it came from, and what the replay changed is recorded on the prompt.
import { ulid, toOpenAI, path, type Node, type Store, type Tree, type Block } from '../../core/src/mod.ts'
import { newRun, type Run } from './agent.ts'
import { apiKey } from './keys.ts'

export interface Endpoint {
  id: string; name: string; base: string
  /** A cloud API: its key (none: not offered), and which of its models are chat models. */
  key?: () => string | undefined; chat?: (model: string) => boolean
}
export const ENDPOINTS: Endpoint[] = [
  { id: 'ollama', name: 'Ollama', base: 'http://127.0.0.1:11434/v1' },
  { id: 'lmstudio', name: 'LM Studio', base: 'http://127.0.0.1:1234/v1' },
  { id: 'llamacpp', name: 'llama.cpp / mlx', base: 'http://127.0.0.1:8080/v1' },
  ...(process.env.PT_OPENAI_BASE ? [{ id: 'custom', name: 'OpenAI-compatible', base: process.env.PT_OPENAI_BASE.replace(/\/$/, ''),
    key: () => apiKey('custom', 'PT_OPENAI_KEY') ?? '' }] : []),
  { id: 'openai', name: 'OpenAI API', base: 'https://api.openai.com/v1', key: () => apiKey('openai', 'OPENAI_API_KEY'),
    chat: m => /^(gpt-|o\d|chatgpt-)/.test(m) && !/(audio|realtime|tts|transcribe|image|search)/.test(m) },
  { id: 'openrouter', name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', key: () => apiKey('openrouter', 'OPENROUTER_API_KEY') },
]
const auth = (e: Endpoint): Record<string, string> => { const k = e.key?.(); return k ? { authorization: `Bearer ${k}` } : {} }

export interface LocalAgent { id: string; name: string; available: boolean; hint?: string; models: { id: string; label: string }[] }
let cache: { at: number; list: LocalAgent[] } | null = null

/** What each endpoint serves now (cached for 10 s). Models are `<endpoint>/<model>`. */
export async function discover(): Promise<LocalAgent[]> {
  if (cache && Date.now() - cache.at < 10_000) return cache.list
  const list = await Promise.all(ENDPOINTS.map(async e => {
    const hint = e.key ? 'no API key' : 'not running'
    if (e.key && e.key() === undefined) return { id: e.id, name: e.name, available: false, hint, models: [] }
    try {
      const r = await fetch(`${e.base}/models`, { headers: auth(e), signal: AbortSignal.timeout(e.key ? 4000 : 800) })
      if (!r.ok) throw new Error(String(r.status))
      const j = await r.json() as { data?: { id: string }[] }
      const models = (j.data ?? []).map(m => m.id).filter(m => !/embed/i.test(m) && (e.chat?.(m) ?? true)).sort().map(m => ({ id: `${e.id}/${m}`, label: m }))
      return { id: e.id, name: e.name, available: true, models }
    } catch (x) { return { id: e.id, name: e.name, available: false, hint: e.key ? `key rejected` : hint, models: [] } }
  }))
  cache = { at: Date.now(), list }
  return list
}

export const isLocal = (model: string) => ENDPOINTS.some(e => model.startsWith(e.id + '/'))

export interface LocalReq {
  store: Store
  tree: string                         // the store tree the turn's last node is in (new nodes go there)
  conv: Tree                           // the whole conversation, for the path
  anchor?: string                      // the node to reply under (none: the first prompt of a new tree)
  text: string
  model: string
  effort?: string                      // the Anthropic API: output_config.effort
  turnOf: (tree: string, node: string) => string | undefined   // after writing: the new turn's id
}

/** Stream a reply; events: { type: 'pt_text', text } (the reply so far), then { type: 'pt_done', turn }. */
export function startLocalRun(r: LocalReq): Run {
  if (!r.text.trim()) throw new Error('empty prompt')
  const ep = ENDPOINTS.find(e => r.model.startsWith(e.id + '/'))
  if (!ep) throw new Error('unknown model')
  const name = r.model.slice(ep.id.length + 1)
  if (r.anchor && !r.conv.nodes.has(r.anchor)) throw new Error('that turn is not in the store')
  const ctx = (r.anchor ? path(r.conv, r.anchor) : [])
  const replay = toOpenAI(r.store, ctx, r.model)
  const run = newRun('')
  run.emit(JSON.stringify({ type: 'pt_start', branch: false, model: r.model }))

  const t0 = new Date().toISOString()
  const prompt: Node = {
    id: ulid(t0), parents: r.anchor ? [r.anchor] : [], ts: t0, kind: 'message', role: 'user', actor: { provider: 'user' },
    content: [{ t: 'text', md: r.text }], source: { adapter: 'prompt-tree', uri: ep.base },
    meta: { context_transform: replay.transform },
  }
  const messages = [...replay.messages, { role: 'user', content: r.text }]
  ;(async () => {
    let text = '', thinking = '', usage: unknown
    try {
      const ac = new AbortController()
      run.stop = () => ac.abort()                     // (the page's Stop)
      const res = await fetch(`${ep.base}/chat/completions`, {
        signal: ac.signal, method: 'POST', headers: { 'content-type': 'application/json', ...auth(ep) },
        body: JSON.stringify({ model: name, messages, stream: true, stream_options: { include_usage: true } }),
      })
      if (!res.ok || !res.body) throw new Error(`${ep.name}: ${res.status} ${(await res.text().catch(() => '')).slice(0, 300)}`)
      const dec = new TextDecoder()
      let buf = ''
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true })
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
          if (!line.startsWith('data:')) continue
          const d = line.slice(5).trim()
          if (d === '[DONE]') continue
          let j: any
          try { j = JSON.parse(d) } catch { continue }
          if (j.usage) usage = j.usage
          const delta = j.choices?.[0]?.delta ?? {}
          const th = delta.reasoning ?? delta.reasoning_content
          if (th) { thinking += th; run.emit(JSON.stringify({ type: 'pt_thinking', text: thinking })) }
          if (delta.content) { text += delta.content; run.emit(JSON.stringify({ type: 'pt_text', text })) }
        }
      }
      const t1 = new Date().toISOString()
      const content: Block[] = [...(thinking ? [{ t: 'thinking' as const, text: thinking, provider: ep.id }] : []), { t: 'text', md: text }]
      const reply: Node = {
        id: ulid(t1), parents: [prompt.id], ts: t1, kind: 'message', role: 'assistant', actor: { provider: ep.id, model: r.model },
        content, source: { adapter: 'prompt-tree', uri: ep.base },
        raw: { format: 'openai-chat-request', ref: r.store.putBlob(JSON.stringify({ model: name, messages })) },
        ...(usage ? { meta: { usage } } : {}),
      }
      r.store.append(r.tree, [{ e: 'node', node: prompt }, { e: 'node', node: reply }])
      run.finish({ code: 0, turn: r.turnOf(r.tree, reply.id) })
    } catch (e) {
      run.finish({ code: null, error: (e as Error).message })
    }
  })()
  return run
}
