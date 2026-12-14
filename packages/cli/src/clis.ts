// Sending to other agents' CLIs (SPEC §2.2): Codex and Gemini, each through its own unmodified binary,
// headless, in the chat's folder. A chat of theirs is continued where it ends (`codex exec resume`,
// `gemini --resume` where the installed Gemini CLI has it); anywhere else (a branch from an earlier
// turn, another agent's chat, a new chat) starts a session of their own, given the conversation so far
// as its prompt. Their JSON events are passed to the page as the Claude Code events it already shows
// (text, thinking, tool calls and results); the session file they write is read in as it grows.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codex as cx, gemini as gm } from '../../core/src/mod.ts'
import { newRun, permServer, type ModelInfo, type Run } from './agent.ts'
import { codexSettings } from './perms.ts'
import { launch, type Proc, type RunRecord } from './detach.ts'

export type Cli = 'codex' | 'gemini'
export const cliOf = (model: string): Cli | null => (model.startsWith('codex/') ? 'codex' : model.startsWith('gemini/') ? 'gemini' : null)
const BRIDGE = fileURLToPath(new URL('./codexbridge.ts', import.meta.url))
const modelArg = (model: string) => { const m = model.replace(/^\w+\//, ''); return m && m !== 'default' ? ['-m', m] : [] }

let help: Record<string, string> = {}
const helpOf = (bin: string) => (help[bin] ??= (() => { try { return execFileSync(bin, ['--help'], { encoding: 'utf8', timeout: 8000 }) } catch { return '' } })())
/** What the installed Gemini CLI can do (old ones print text only and can't resume). */
export const geminiCan = () => ({ resume: /--resume\b/.test(helpOf('gemini')), json: /stream-json/.test(helpOf('gemini')) })
export const forgetHelp = () => { help = {} }

export interface CliReq {
  cli: Cli; model: string; cwd?: string
  effort?: string                  // Codex: its reasoning effort (model_reasoning_effort)
  perm?: string                    // the permission mode chosen in the prompt bar (codexMode / Gemini's --approval-mode)
  text: string                     // what is sent
  session?: string                 // continue this session of theirs (at its end)
  fork?: boolean                   // Codex: a copy of it, continued (a branch from its end)
  rec?: Partial<RunRecord>         // kept in its record (a chat it was started from, whether to title it)
}
/** Codex's sandbox and approvals for a prompt bar mode (none chosen: the project's codex.json, or its config). */
const codexMode = (m?: string): { sandbox?: string; approvalPolicy?: string } =>
  m === 'read-only' ? { sandbox: 'read-only', approvalPolicy: 'on-request' } : m === 'ask' ? { sandbox: 'workspace-write', approvalPolicy: 'untrusted' }
    : m === 'auto' ? { sandbox: 'workspace-write', approvalPolicy: 'on-request' } : m === 'full' ? { sandbox: 'danger-full-access', approvalPolicy: 'never' } : {}
export interface CliHooks {
  /** Read the session file in; the turn it now ends at. */
  sync: (cli: Cli, file: string) => string | undefined
}

const asst = (content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } })
const done = (id: string, error = false) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: error }] } })

/** Codex `exec --json` events, as Claude Code's. */
const seen = new Set<string>()                        // (items whose text has begun: a block opened for each)
const block = (id: string, type: 'text' | 'thinking') => {
  if (seen.has(id)) return []
  seen.add(id); if (seen.size > 2000) seen.clear()
  return [JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type } } })]
}
function codexEvent(e: any): string[] {
  const it = e.item ?? {}
  // the text as it is written (the bridge's; exec gives none): as Claude Code's partial messages
  if (e.type === 'item.delta' && e.delta) return [...block(e.item_id, 'text'), JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: e.delta } } })]
  if (e.type === 'item.reasoning_delta' && e.delta) return [...block(e.item_id, 'thinking'), JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: e.delta } } })]
  if (e.type === 'item.started') {
    if (it.type === 'command_execution') return [asst([{ type: 'tool_use', id: it.id, name: 'Bash', input: { command: it.command } }])]
    if (it.type === 'mcp_tool_call') return [asst([{ type: 'tool_use', id: it.id, name: `${it.server}.${it.tool}`, input: it.arguments ?? {} }])]
    if (it.type === 'web_search') return [asst([{ type: 'tool_use', id: it.id, name: 'WebSearch', input: { query: it.query } }])]
    return []
  }
  if (e.type === 'item.completed') {
    if (it.type === 'agent_message' && it.text) return [asst([{ type: 'text', text: it.text }])]
    if (it.type === 'reasoning' && it.text) return [asst([{ type: 'thinking', thinking: it.text }])]
    if (it.type === 'command_execution' || it.type === 'mcp_tool_call' || it.type === 'web_search') return [done(it.id, it.status === 'failed' || (typeof it.exit_code === 'number' && it.exit_code !== 0))]
    if (it.type === 'file_change') return [asst([{ type: 'tool_use', id: it.id, name: 'Edit', input: { file_path: (it.changes ?? []).map((c: any) => c.path).join(', ') } }]), done(it.id, it.status === 'failed')]
    if (it.type === 'todo_list') return [asst([{ type: 'tool_use', id: it.id, name: 'TodoWrite', input: { todos: (it.items ?? []).map((x: any) => ({ content: x.text, status: x.completed ? 'completed' : 'pending' })) } }])]
    if (it.type === 'error') return [JSON.stringify({ type: 'result', is_error: true, result: it.message })]
  }
  if (e.type === 'turn.failed' || e.type === 'error') return [JSON.stringify({ type: 'result', is_error: true, result: e.error?.message ?? e.message ?? 'Codex failed' })]
  return []
}

/** Gemini `--output-format stream-json` events (newer CLIs), as Claude Code's. */
function geminiEvent(e: any, text: { s: string }): string[] {
  if (e.type === 'message' && e.role === 'assistant' && typeof e.content === 'string') {
    text.s = e.delta ? text.s + e.content : e.content
    return [JSON.stringify({ type: 'pt_text', text: text.s })]
  }
  if (e.type === 'tool_use') return [asst([{ type: 'tool_use', id: e.tool_id, name: e.tool_name, input: e.parameters ?? {} }])]
  if (e.type === 'tool_result') return [done(e.tool_id, e.status === 'error')]
  if (e.type === 'error') return [JSON.stringify({ type: 'result', is_error: true, result: e.message ?? 'Gemini failed' })]
  return []
}

/** The Codex rollout file of a thread (the newest, if a resume wrote another). */
function codexFile(thread: string): string | undefined {
  const files = cx.sessionFiles().filter(f => f.endsWith(`${thread}.jsonl`))
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
}

/** Sessions a run here is working on now. */
export const active = new Set<string>()

export function startCliRun(r: CliReq, hooks: CliHooks): Run {
  if (!r.text.trim()) throw new Error('empty prompt')
  const cwd = r.cwd && existsSync(r.cwd) ? r.cwd : homedir()
  const run = newRun('')
  const t0 = Date.now()
  let args: string[]
  const g = r.cli === 'gemini' ? geminiCan() : { resume: false, json: false }
  let bin: string = r.cli
  if (r.cli === 'codex') {                            // through its app server, for the text as it comes (codexbridge.ts)
    const model = modelArg(r.model)[1]
    bin = process.execPath
    args = ['--disable-warning=ExperimentalWarning', BRIDGE, JSON.stringify({ bin: 'codex', cwd, ...(r.session ? { session: r.session } : {}), ...(r.fork ? { fork: true } : {}),
      ...(model ? { model } : {}), ...(r.effort ? { effort: r.effort } : {}),
      // its questions to the page (approvals), and the project's settings for it (perms.ts)
      ...(permServer() ? { perm: { tokenFile: permServer(), run: run.id } } : {}), settings: { ...codexSettings(cwd), ...codexMode(r.perm) } })]
  } else {
    const am = r.perm && /^(default|auto_edit|yolo|plan)$/.test(r.perm) && /--approval-mode/.test(helpOf('gemini')) ? ['--approval-mode', r.perm] : []
    args = [...modelArg(r.model), ...am, ...(g.json ? ['--output-format', 'stream-json'] : []), ...(r.session && g.resume ? ['--resume', r.session] : [])]
  }
  run.emit(JSON.stringify({ type: 'pt_start', model: r.model, cwd }))
  // detached: it keeps going (and writing its session) if the server stops; see detach.ts
  const proc = launch(run.id, bin, args, cwd, r.text, { kind: r.cli, ...(r.session ? { session: r.session } : {}), ...(r.fork ? { fork: true } : {}), ...r.rec })
  followCli(run, proc, hooks, t0, !g.json && r.cli === 'gemini')
  return run
}

/** A Codex or Gemini turn (begun here, or before a restart): its events, translated, to the run; its
 *  session found (by the thread its first event names) and synced while it runs and when it ends. */
export function followCli(run: Run, proc: Proc, hooks: CliHooks, t0 = Date.parse(proc.rec.started), plainText = false) {
  const rec = proc.rec, cli = rec.kind as Cli, cwd = rec.cwd
  run.proc = proc
  let file: string | undefined, thread = !rec.fork ? rec.session : undefined
  if (thread) active.add(thread)
  const find = () => {
    if (file) return file
    if (cli === 'codex') file = thread ? codexFile(thread) : undefined
    else file = thread ? gm.sessionFile(thread) : gm.newestSession(cwd, t0)
    return file
  }
  let plain = ''
  const gtext = { s: '' }
  proc.onLine(l => {
    if (plainText) { plain += (plain ? '\n' : '') + l; run.emit(JSON.stringify({ type: 'pt_text', text: plain })); return }   // an old Gemini CLI: its text
    let e: any
    try { e = JSON.parse(l) } catch { return }
    if (e.type === 'thread.started' && e.thread_id) { thread = e.thread_id; active.add(thread!) }
    if (e.type === 'init' && e.session_id) thread = e.session_id                 // Gemini
    for (const x of cli === 'codex' ? codexEvent(e) : geminiEvent(e, gtext)) run.emit(x)
  })
  const sync = () => { const f = find(), t = f ? hooks.sync(cli, f) : undefined; if (t) run.tree = t.split('/')[0]; return t }
  const tick = setInterval(() => { try { sync() } catch { /* mid-write */ } }, 1000)
  proc.onExit(code => {
    if (run.done) return
    clearInterval(tick)
    if (thread) active.delete(thread)
    let turn: string | undefined
    try { turn = sync() } catch { /* reported below */ }
    let err = proc.stderr()
    if (/already has an active writer/.test(err)) err = 'Codex is already running this session elsewhere (another run, or `codex resume` in a terminal). Send again when it ends.'
    if (/not running in a trusted directory/.test(err)) err = `Gemini doesn't trust ${cwd} yet: run \`gemini\` there once and trust the folder, then send again.`
    if (code === 127 && !err.trim()) err = `${cli} could not be started`
    const why = code === null ? (turn ? undefined : 'it stopped before it finished')
      : code ? err.trim().split('\n').filter(l => !/^\s*at /.test(l) && !/^Loaded cached credentials/.test(l)).slice(-6).join('\n') || `exit ${code}` : undefined
    run.finish({ code, turn, error: why ?? (turn ? undefined : `${cli} answered, but its session file was not found`) })
  })
}

/** The models each CLI offers here: its default (from its own config), and the ones commonly used. */
export function cliModels(cli: Cli): ModelInfo[] {
  if (cli === 'codex') {
    const home = process.env.CODEX_HOME ?? join(homedir(), '.codex')
    let def = '', defEffort = ''
    try {
      const cfg = readFileSync(join(home, 'config.toml'), 'utf8')
      def = /^\s*model\s*=\s*"([^"]+)"/m.exec(cfg)?.[1] ?? ''
      defEffort = /^\s*model_reasoning_effort\s*=\s*"([^"]+)"/m.exec(cfg)?.[1] ?? ''
    } catch { /* none */ }
    // the models Codex itself offers (its picker's list, cached by the CLI), best first
    let ms: { slug: string; display_name?: string; visibility?: string; priority?: number; default_reasoning_level?: string
      supported_reasoning_levels?: { effort: string }[]; context_window?: number; effective_context_window_percent?: number }[] = []
    try { ms = JSON.parse(readFileSync(join(home, 'models_cache.json'), 'utf8')).models ?? [] } catch { /* none */ }
    const list = ms.filter(m => m.slug && m.visibility !== 'hide').sort((a, b) => +(b.slug === def) - +(a.slug === def) || (a.priority ?? 99) - (b.priority ?? 99))   // its default first
    const out: ModelInfo[] = list.map(m => ({ id: `codex/${m.slug}`, label: `${m.display_name ?? m.slug}${m.slug === def ? ' (default)' : ''}`,
      ...(m.supported_reasoning_levels?.length ? { efforts: m.supported_reasoning_levels.map(l => l.effort), effort: defEffort || m.default_reasoning_level } : {}),
      ...(m.context_window ? { context: Math.round(m.context_window * (m.effective_context_window_percent ?? 100) / 100) } : {}) }))
    if (def && !list.some(m => m.slug === def)) out.unshift({ id: `codex/${def}`, label: `${def} (default)` })
    return out.length ? out : [{ id: 'codex/default', label: 'default' }]
  }
  let def = ''
  try { def = JSON.parse(readFileSync(join(homedir(), '.gemini', 'settings.json'), 'utf8'))?.model?.name ?? '' } catch { /* none */ }
  return [{ id: 'gemini/default', label: def ? `${def} (default)` : 'default', context: 1_048_576 }]
}
export const sessionsDirExists = (cli: Cli) => existsSync(cli === 'codex' ? cx.defaultDir() : gm.defaultDir()) && readdirSync(cli === 'codex' ? cx.defaultDir() : gm.defaultDir()).length > 0
