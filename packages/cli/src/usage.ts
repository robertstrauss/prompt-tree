// How full a chat's context is, the tokens it has used, and (where the agent reports it) how much of
// its plan's usage limit is gone: for the two circles beside the prompt field's agent and model.
// Read from what each agent writes: Codex's token_count events (context window and plan limits too),
// Claude Code's and Gemini's per-message usage, and the usage this app keeps on API and local replies.
import { closeSync, fstatSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Tree } from '../../core/src/mod.ts'
import { CLAUDE_CONTEXT, OLD_CLAUDE_CONTEXT } from './agent.ts'

export interface Usage {
  context?: { used: number; window?: number }            // tokens in its context now, of how many
  tokens?: { input: number; output: number; cached?: number }   // all its turns together
  limits?: { label: string; used: number; resets?: string }[]  // percent of a plan limit used (Codex)
  model?: string
  note?: string                                           // why something is missing
}

/** The last `n` bytes of a file, as lines (the first, probably cut, dropped). */
function tailLines(file: string, n = 4 << 20): string[] {
  try {
    const fd = openSync(file, 'r'), size = fstatSync(fd).size, k = Math.min(size, n), b = Buffer.alloc(k)
    readSync(fd, b, 0, k, size - k); closeSync(fd)
    const lines = b.toString('utf8').split('\n')
    return k < size ? lines.slice(1) : lines
  } catch { return [] }
}
const parse = (l: string) => { try { return JSON.parse(l) } catch { return null } }

/** A model's context window: 1M for current Claude models (and `[1m]` variants), 200k for older ones;
 *  never less than what a reply already used (a session can run with a larger window than its id says). */
export const windowFor = (model?: string, used = 0) => {
  const w = !model ? CLAUDE_CONTEXT
    : /\[1m\]|-1m\b/i.test(model) ? 1_000_000
    : /gemini/i.test(model) ? 1_048_576
    : /claude-(3|(opus|sonnet|haiku)-4-[0-5]\b|(opus|sonnet|haiku)-4-\d{8}|(opus|sonnet|haiku)-4$)/i.test(model) ? OLD_CLAUDE_CONTEXT
    : CLAUDE_CONTEXT
  return used > w ? Math.max(1_000_000, used) : w
}

function codexLimits(rl: any): Usage['limits'] {
  const out: NonNullable<Usage['limits']> = []
  for (const [k, w] of [['primary', rl?.primary], ['secondary', rl?.secondary]] as const) {
    if (!w || typeof w.used_percent !== 'number') continue
    const mins = w.window_minutes as number | undefined
    const label = mins ? (mins >= 1440 * 6 ? 'weekly limit' : mins >= 60 ? `${Math.round(mins / 60)}-hour limit` : `${mins}-minute limit`) : `${k} limit`
    out.push({ label, used: w.used_percent, ...(w.resets_at ? { resets: new Date(w.resets_at * 1000).toISOString() } : {}) })
  }
  return out.length ? out : undefined
}

/** Codex: its newest token_count; its plan limits from the newest any session wrote (they are the account's). */
function codex(file: string, sessionsDir: string): Usage {
  let tc: any
  for (const l of tailLines(file).reverse()) { const o = parse(l); if (o?.type === 'event_msg' && o.payload?.type === 'token_count' && o.payload.info) { tc = o.payload; break } }
  const u: Usage = {}
  if (tc?.info) {
    const last = tc.info.last_token_usage ?? {}, tot = tc.info.total_token_usage ?? {}
    u.context = { used: (last.input_tokens ?? 0) + (last.output_tokens ?? 0), window: tc.info.model_context_window }
    // (Codex counts cached input inside input_tokens; here input is what was not cached)
    u.tokens = { input: (tot.input_tokens ?? 0) - (tot.cached_input_tokens ?? 0), output: tot.output_tokens ?? 0, cached: tot.cached_input_tokens ?? 0 }
  }
  let rl = tc?.rate_limits, at = 0
  // a newer reading in another session (limits are per account): the newest few files are looked at
  try {
    const days = readdirSync(sessionsDir).sort().slice(-1).flatMap(y => readdirSync(join(sessionsDir, y)).sort().slice(-1).flatMap(m =>
      readdirSync(join(sessionsDir, y, m)).sort().slice(-2).map(d => join(sessionsDir, y, m, d))))
    const files = days.flatMap(d => readdirSync(d).filter(f => f.endsWith('.jsonl')).map(f => join(d, f)))
      .map(f => ({ f, t: statSync(f).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, 4)
    for (const { f } of files) for (const l of tailLines(f, 512 << 10).reverse()) {
      const o = parse(l)
      if (o?.type === 'event_msg' && o.payload?.type === 'token_count' && o.payload.rate_limits) {
        const t = Date.parse(o.timestamp ?? '') || 0
        if (t > at) { at = t; rl = o.payload.rate_limits }
        break
      }
    }
  } catch { /* no sessions folder */ }
  const limits = codexLimits(rl)
  if (limits) u.limits = limits
  return u
}

/** Claude Code: the newest reply's input (with its cache) is the context; replies summed for the totals. */
function claudeCode(file: string): Usage {
  // a reply streamed as several lines shares its id: its last line has its final counts
  const byId = new Map<string, any>()
  let last: any, model: string | undefined, n = 0
  for (const l of tailLines(file, 32 << 20)) {
    const o = parse(l)
    const m = o?.type === 'assistant' ? o.message : undefined
    if (!m?.usage) continue
    byId.set(m.id ?? `#${n++}`, m.usage)
    last = m.usage; model = m.model
  }
  if (!last) return {}
  const tok = { input: 0, output: 0, cached: 0 }
  for (const u of byId.values()) {
    tok.input += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
    tok.cached += u.cache_read_input_tokens ?? 0
    tok.output += u.output_tokens ?? 0
  }
  const used = (last.input_tokens ?? 0) + (last.cache_creation_input_tokens ?? 0) + (last.cache_read_input_tokens ?? 0) + (last.output_tokens ?? 0)
  return { context: { used, window: windowFor(model, used) }, tokens: tok, model,
           note: 'Claude Code does not tell other programs how much of its plan limit is used' }
}

/** Gemini: each reply's tokens (input is the context it was given). */
function gemini(file: string): Usage {
  const tok = { input: 0, output: 0, cached: 0 }
  let last: any, model: string | undefined
  for (const l of tailLines(file, 32 << 20)) {
    const o = parse(l)
    const t = o?.tokens
    if (!t || o.type !== 'gemini') continue
    tok.input += (t.input ?? 0) - (t.cached ?? 0); tok.output += (t.output ?? 0) + (t.thoughts ?? 0); tok.cached += t.cached ?? 0   // (cached is part of Gemini's input)
    last = t; model = o.model
  }
  if (!last) return {}
  return { context: { used: (last.input ?? 0) + (last.output ?? 0), window: windowFor(model ?? 'gemini') }, tokens: tok, model }
}

/** A chat this app runs (the Anthropic API, a local model): the usage kept on its replies. */
function own(t: Tree): Usage {
  const tok = { input: 0, output: 0, cached: 0 }
  let last: any, lastTs = '', model: string | undefined
  for (const n of t.nodes.values()) {
    const u = (n.meta as any)?.usage
    if (!u) continue
    const input = (u.input_tokens ?? u.prompt_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
    tok.input += input; tok.output += u.output_tokens ?? u.completion_tokens ?? 0; tok.cached += u.cache_read_input_tokens ?? 0
    if (n.ts >= lastTs) { lastTs = n.ts; last = { ...u, input: input + (u.cache_read_input_tokens ?? 0) }; model = n.actor?.model }
  }
  if (!last) return {}
  const anthropicModel = !!model && /^claude-/.test(model)
  return { context: { used: last.input + (last.output_tokens ?? last.completion_tokens ?? 0), ...(anthropicModel ? { window: windowFor(model) } : {}) }, tokens: tok, model }
}

export function usageOf(t: Tree, sessionsDirs: { codex: string }): Usage {
  const file = t.info.uri
  if (t.info.adapter === 'codex' && file) return codex(file, sessionsDirs.codex)
  if (t.info.adapter === 'claude-code' && file) return claudeCode(file)
  if (t.info.adapter === 'gemini' && file) return gemini(file)
  return own(t)
}
