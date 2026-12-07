// The connections screen (SPEC §2.2): every agent, local model server and API prompt-tree can use,
// whether it is ready, how to set up the rest (commands to copy), and a test that makes a round trip
// costing nothing (a version, a model list). Subscriptions are only ever used through the unmodified
// `claude` binary: its test is `claude --version`, which reads no credentials.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { claudeAvailable } from './agent.ts'
import * as anthropic from './anthropic.ts'
import { embedModel } from './embed.ts'
import { ENDPOINTS, discover } from './local.ts'

export interface Connection {
  id: string
  kind: 'agent' | 'local' | 'api' | 'embed'
  name: string
  status: 'ready' | 'off' | 'missing' | 'partial'
  detail: string
  setup: string[]                 // commands or steps, to copy
  testable: boolean
}

const onPath = (bin: string) => (process.env.PATH ?? '').split(delimiter).some(d => d && existsSync(join(d, bin)))

const SETUP: Record<string, string[]> = {
  'claude-code': ['npm install -g @anthropic-ai/claude-code', 'claude   # sign in with Anthropic, once'],
  codex: ['npm install -g @openai/codex', 'pnpm pt import codex   # its sessions, as columns'],
  gemini: ['npm install -g @google/gemini-cli'],
  ollama: ['brew install ollama && ollama serve', 'ollama pull qwen3:8b'],
  lmstudio: ['LM Studio → Developer → Start server (port 1234)'],
  llamacpp: ['llama-server -m model.gguf --port 8080', 'mlx_lm.server --model <model> --port 8080'],
  anthropic: ['ant auth login', 'security add-generic-password -s prompt-tree -a anthropic -w'],
  openai: ['security add-generic-password -s prompt-tree -a openai -w   # or OPENAI_API_KEY'],
  openrouter: ['security add-generic-password -s prompt-tree -a openrouter -w   # or OPENROUTER_API_KEY'],
  custom: ['PT_OPENAI_BASE=<url> PT_OPENAI_KEY=<key> pnpm pt serve'],
  embed: ['ollama pull nomic-embed-text   # or set PT_EMBED_MODEL'],
}

export async function connections(): Promise<Connection[]> {
  const [locals, emb] = await Promise.all([discover(), embedModel().catch(() => null)])
  const claude = claudeAvailable(), codex = onPath('codex'), gemini = onPath('gemini')
  const a = anthropic.agentInfo()
  return [
    { id: 'claude-code', kind: 'agent', name: 'Claude Code', status: claude ? 'ready' : 'missing', testable: claude,
      detail: claude ? 'the `claude` binary: your subscription, its sessions, resume and fork' : 'not installed', setup: SETUP['claude-code'] },
    { id: 'codex', kind: 'agent', name: 'Codex CLI', status: codex ? 'partial' : 'missing', testable: codex,
      detail: codex ? 'installed: its sessions import (pt import codex); sending to it is not connected yet' : 'not installed', setup: SETUP.codex },
    { id: 'gemini', kind: 'agent', name: 'Gemini CLI', status: gemini ? 'partial' : 'missing', testable: gemini,
      detail: gemini ? 'installed; not connected yet' : 'not installed', setup: SETUP.gemini },
    ...locals.map(l => {
      const ep = ENDPOINTS.find(e => e.id === l.id)
      const api = !!ep?.key
      return { id: l.id, kind: api ? 'api' as const : 'local' as const, name: l.name, status: l.available ? 'ready' as const : 'off' as const, testable: !api || l.available,
        detail: l.available ? `${l.models.length} chat model${l.models.length === 1 ? '' : 's'}${api ? '' : ` at ${ep?.base}`}` : l.hint ?? 'off', setup: SETUP[l.id] ?? [] }
    }).sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'local' ? -1 : 1)),
    { id: 'anthropic', kind: 'api', name: a.name, status: a.available ? 'ready' : 'off', testable: a.available,
      detail: a.available ? 'a key or an `ant` profile is set' : 'no API key', setup: SETUP.anthropic },
    { id: 'embed', kind: 'embed', name: 'Embeddings (semantic search)', status: emb ? 'ready' : 'off', testable: false,
      detail: emb ? `${emb.name} on ${emb.ep.name}` : 'no local embedding model: search is exact only', setup: SETUP.embed },
  ]
}

const run = (bin: string, args: string[]) => new Promise<string>((ok, bad) =>
  execFile(bin, args, { timeout: 15_000 }, (e, out, err) => (e ? bad(new Error((err || e.message).trim().split('\n')[0])) : ok(out.trim().split('\n')[0]))))

/** A round trip to one connection; costs nothing. */
export async function test(id: string): Promise<{ ok: boolean; detail: string; ms: number }> {
  const t0 = Date.now()
  try {
    let detail: string
    if (id === 'claude-code') detail = await run(process.env.PT_CLAUDE ?? 'claude', ['--version'])
    else if (id === 'codex' || id === 'gemini') detail = await run(id, ['--version'])
    else if (id === 'anthropic') detail = await anthropic.testConnection()
    else {
      const ep = ENDPOINTS.find(e => e.id === id)
      if (!ep) throw new Error('unknown connection')
      const k = ep.key?.()
      if (ep.key && k === undefined) throw new Error('no API key')
      const r = await fetch(`${ep.base}/models`, { headers: k ? { authorization: `Bearer ${k}` } : {}, signal: AbortSignal.timeout(6000) })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const j = await r.json() as { data?: unknown[] }
      detail = `reachable; ${j.data?.length ?? 0} models listed`
    }
    return { ok: true, detail, ms: Date.now() - t0 }
  } catch (e) {
    const m = (e as Error).message
    return { ok: false, detail: /fetch failed|ECONNREFUSED|timeout|aborted/i.test(m) ? 'not running (nothing answered)' : m, ms: Date.now() - t0 }
  }
}
