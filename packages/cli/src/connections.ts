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

export interface Step { label: string; cmd: string }   // what is left to do: "Install", "Connect", "Start", …
export interface Connection {
  id: string
  kind: 'agent' | 'local' | 'api' | 'embed'
  name: string
  status: 'ready' | 'off' | 'missing' | 'partial'
  detail: string                  // a few words: "installed and connected", "not running"
  setup: Step[]                   // only the steps not done yet (commands, to copy)
  testable: boolean
}

const onPath = (bin: string) => (process.env.PATH ?? '').split(delimiter).some(d => d && existsSync(join(d, bin)))
const step = (label: string, cmd: string): Step => ({ label, cmd })

const INSTALL: Record<string, Step[]> = {
  'claude-code': [step('Install', 'npm install -g @anthropic-ai/claude-code'), step('Sign in', 'claude')],
  codex: [step('Install', 'npm install -g @openai/codex')],
  gemini: [step('Install', 'npm install -g @google/gemini-cli')],
}
const START: Record<string, Step[]> = {
  ollama: [step('Start', 'ollama serve'), step('Add a model', 'ollama pull qwen3:8b')],
  lmstudio: [step('Start', 'LM Studio → Developer → Start server (port 1234)')],
  llamacpp: [step('Start', 'llama-server -m model.gguf --port 8080')],
  openai: [step('Add a key', 'security add-generic-password -s prompt-tree -a openai -w')],
  openrouter: [step('Add a key', 'security add-generic-password -s prompt-tree -a openrouter -w')],
  custom: [step('Connect', 'PT_OPENAI_BASE=<url> PT_OPENAI_KEY=<key> pnpm pt serve')],
}

export async function connections(): Promise<Connection[]> {
  const [locals, emb] = await Promise.all([discover(), embedModel().catch(() => null)])
  const claude = claudeAvailable(), codex = onPath('codex'), gemini = onPath('gemini'), ollama = onPath('ollama')
  const a = anthropic.agentInfo()
  return [
    { id: 'claude-code', kind: 'agent', name: 'Claude Code', status: claude ? 'ready' : 'missing', testable: claude,
      detail: claude ? 'installed and connected' : 'not installed', setup: claude ? [] : INSTALL['claude-code'] },
    { id: 'codex', kind: 'agent', name: 'Codex CLI', status: codex ? 'partial' : 'missing', testable: codex,
      detail: codex ? 'installed · import only' : 'not installed', setup: codex ? [step('Import its sessions', 'pnpm pt import codex')] : INSTALL.codex },
    { id: 'gemini', kind: 'agent', name: 'Gemini CLI', status: gemini ? 'partial' : 'missing', testable: gemini,
      detail: gemini ? 'installed · sending not supported yet' : 'not installed', setup: gemini ? [] : INSTALL.gemini },
    ...locals.map(l => {
      const ep = ENDPOINTS.find(e => e.id === l.id)
      const api = !!ep?.key
      const steps = l.id === 'ollama' && !ollama ? [step('Install', 'brew install ollama'), ...START.ollama] : START[l.id] ?? []
      return { id: l.id, kind: api ? 'api' as const : 'local' as const, name: l.name, status: l.available ? 'ready' as const : 'off' as const, testable: !api || l.available,
        detail: l.available ? `connected · ${l.models.length} model${l.models.length === 1 ? '' : 's'}` : api ? 'no API key' : 'not running',
        setup: l.available ? [] : steps }
    }).sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'local' ? -1 : 1)),
    { id: 'anthropic', kind: 'api', name: a.name, status: a.available ? 'ready' : 'off', testable: a.available,
      detail: a.available ? 'connected' : 'no API key', setup: a.available ? [] : [step('Connect', 'ant auth login')] },
    { id: 'embed', kind: 'embed', name: 'Embeddings (semantic search)', status: emb ? 'ready' : 'off', testable: false,
      detail: emb ? `connected · ${emb.name}` : 'off · search is exact only', setup: emb ? [] : [step('Connect', 'ollama pull nomic-embed-text')] },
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
    return { ok: false, detail: /fetch failed|ECONNREFUSED|timeout|aborted/i.test(m) ? 'not running' : m, ms: Date.now() - t0 }
  }
}
