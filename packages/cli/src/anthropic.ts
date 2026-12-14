// The Anthropic API (SPEC §2.2), with the user's own API key or `ant auth login` profile — never a
// Claude subscription (that is only ever used through the `claude` binary). Like a local model: the
// path to the turn is replayed (toAnthropic), and the prompt and the reply are written as new nodes
// under the turn, with what the replay changed recorded on the prompt.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import Anthropic from '@anthropic-ai/sdk'
import { ulid, toAnthropic, path, type Node, type Block } from '../../core/src/mod.ts'
import { newRun, CLAUDE_MODELS, type Run } from './agent.ts'
import { apiKey } from './keys.ts'
import type { LocalAgent, LocalReq } from './local.ts'

export const PREFIX = 'anthropic/'
export const isAnthropic = (model: string) => model.startsWith(PREFIX)

const profile = () => existsSync(join(process.env.ANTHROPIC_CONFIG_DIR ?? join(homedir(), '.config', 'anthropic')))
/** A client from prompt-tree's keychain item, else the SDK's own resolution (env key, `ant` profile). */
function client(): Anthropic | null {
  const key = apiKey('anthropic', 'ANTHROPIC_API_KEY')
  const baseURL = process.env.PT_ANTHROPIC_BASE
  if (key) return new Anthropic({ apiKey: key, ...(baseURL ? { baseURL } : {}) })
  if (process.env.ANTHROPIC_AUTH_TOKEN || profile()) return new Anthropic(baseURL ? { baseURL } : {})
  return null
}

export function agentInfo(): LocalAgent {
  const ok = !!apiKey('anthropic', 'ANTHROPIC_API_KEY') || !!process.env.ANTHROPIC_AUTH_TOKEN || profile()
  return { id: 'anthropic', name: 'Anthropic API', available: ok, hint: 'no API key',
           models: CLAUDE_MODELS.map(m => ({ ...m, id: PREFIX + m.id })) }
}

/** A round trip that costs nothing: list one model. */
export async function testConnection(): Promise<string> {
  const c = client()
  if (!c) throw new Error('no API key')
  const page = await c.models.list({ limit: 1 })
  return `reachable; e.g. ${page.data[0]?.id ?? 'no models listed'}`
}

// a refusal re-runs on another model inside the same call (not offered for Haiku)
const FALLBACK = /^claude-(fable|mythos|opus|sonnet)-/

export function startAnthropicRun(r: LocalReq): Run {
  if (!r.text.trim()) throw new Error('empty prompt')
  const model = r.model.slice(PREFIX.length)
  if (!/^claude-[\w.-]+$/.test(model)) throw new Error('unknown model')
  if (r.anchor && !r.conv.nodes.has(r.anchor)) throw new Error('that turn is not in the store')
  const api = client()
  if (!api) throw new Error('No Anthropic API key: run `ant auth login`, set ANTHROPIC_API_KEY, or add one with `security add-generic-password -s prompt-tree -a anthropic -w`')
  const replay = toAnthropic(r.store, (r.anchor ? path(r.conv, r.anchor) : []))
  const messages = replay.messages.map(m => ({ ...m, content: [...m.content] }))
  if (messages.at(-1)?.role === 'user') messages.at(-1)!.content.push({ type: 'text', text: r.text })
  else messages.push({ role: 'user', content: [{ type: 'text', text: r.text }] })
  // tool calls replayed from Claude Code need their tools declared; they can't be run here, so none may be called
  const names = [...new Set(messages.flatMap(m => m.content.filter(c => c.type === 'tool_use').map(c => c.name as string)))]
  const tools = names.map(name => ({ name, description: 'A tool used earlier in this conversation. Not available now.', input_schema: { type: 'object' as const } }))
  const params = {
    model, max_tokens: 64000, messages,
    thinking: { type: 'adaptive' as const, display: 'summarized' as const },
    ...(r.effort && /^(low|medium|high|xhigh|max)$/.test(r.effort) ? { output_config: { effort: r.effort as 'low' | 'medium' | 'high' | 'xhigh' | 'max' } } : {}),
    ...(replay.system ? { system: replay.system } : {}),
    ...(tools.length ? { tools, tool_choice: { type: 'none' as const } } : {}),
    ...(FALLBACK.test(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
  }

  const run = newRun('')
  run.emit(JSON.stringify({ type: 'pt_start', branch: false, model: r.model }))
  const t0 = new Date().toISOString()
  const prompt: Node = {
    id: ulid(t0), parents: r.anchor ? [r.anchor] : [], ts: t0, kind: 'message', role: 'user', actor: { provider: 'user' },
    content: [{ t: 'text', md: r.text }], source: { adapter: 'prompt-tree', uri: 'https://api.anthropic.com' },
    meta: { context_transform: replay.transform },
  }
  ;(async () => {
    let text = '', thinking = ''
    try {
      const stream = api.beta.messages.stream(params)
      run.stop = () => stream.abort()                 // (the page's Stop)
      for await (const e of stream) {
        if (e.type !== 'content_block_delta') continue
        if (e.delta.type === 'text_delta') { text += e.delta.text; run.emit(JSON.stringify({ type: 'pt_text', text })) }
        else if (e.delta.type === 'thinking_delta') { thinking += e.delta.thinking; run.emit(JSON.stringify({ type: 'pt_thinking', text: thinking })) }
      }
      const msg = await stream.finalMessage()
      const content: Block[] = []
      for (const b of msg.content) {
        if (b.type === 'thinking') content.push({ t: 'thinking', text: b.thinking, provider: 'anthropic' })
        else if (b.type === 'text' && b.text) content.push({ t: 'text', md: b.text })
      }
      const refused = msg.stop_reason === 'refusal'
      if (!content.some(b => b.t === 'text')) content.push({ t: 'text', md: refused ? '*(declined)*' : '' })
      const t1 = new Date().toISOString()
      const reply: Node = {
        id: ulid(t1), parents: [prompt.id], ts: t1, kind: 'message', role: 'assistant', actor: { provider: 'anthropic', model: PREFIX + msg.model },
        content, source: { adapter: 'prompt-tree', uri: 'https://api.anthropic.com' },
        raw: { format: 'anthropic-messages-request', ref: r.store.putBlob(JSON.stringify(params)) },
        meta: { usage: msg.usage, stop_reason: msg.stop_reason, ...(refused && msg.stop_details ? { stop_details: msg.stop_details } : {}) },
      }
      r.store.append(r.tree, [{ e: 'node', node: prompt }, { e: 'node', node: reply }])
      run.finish({ code: 0, turn: r.turnOf(r.tree, reply.id), ...(refused ? { error: 'The model declined this request.' } : {}) })
    } catch (e) {
      const msg = e instanceof Anthropic.AuthenticationError ? 'The Anthropic API key was not accepted.'
        : e instanceof Anthropic.RateLimitError ? 'Rate limited by the Anthropic API; try again shortly.'
        : e instanceof Anthropic.APIError ? `Anthropic API: ${e.message}` : (e as Error).message
      run.finish({ code: null, error: msg })
    }
  })()
  return run
}
