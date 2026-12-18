// Sending a prompt (SPEC §1.3 case 1, §2.2): through the plain `claude` binary only, resuming the
// session the turn came from. Continuing at the end of a session appends to it; branching (from an
// earlier turn, or with another model) copies the session's lines up to that turn into a new session
// file and resumes that, so the original stays as it was and the importer sees a fork. A turn Claude
// Code did not write (a local model's, an edit) is continued in a new session seeded with a transcript.
import { spawn } from 'node:child_process'
import { launch, type Proc, type RunRecord } from './detach.ts'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as render from './render-mcp.ts'

/** Claude Code's efforts (`--effort`); its context window (tokens). */
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
export const CLAUDE_CONTEXT = 1_000_000
/** The window of older Claude models (before Opus/Sonnet 4.6). */
export const OLD_CLAUDE_CONTEXT = 200_000
export const CLAUDE_MODELS: ModelInfo[] = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2', efforts: CLAUDE_EFFORTS, context: CLAUDE_CONTEXT },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: CLAUDE_EFFORTS, context: CLAUDE_CONTEXT },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: CLAUDE_EFFORTS, context: CLAUDE_CONTEXT },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', context: CLAUDE_CONTEXT },
]
/** A model an agent offers: the efforts it takes (none: no choice), its default, its context window. */
export interface ModelInfo { id: string; label: string; efforts?: string[]; effort?: string; context?: number }

const bin = () => process.env.PT_CLAUDE ?? 'claude'
export const claudeAvailable = () =>
  !!process.env.PT_CLAUDE || (process.env.PATH ?? '').split(delimiter).some(d => d && existsSync(join(d, 'claude')))

export interface Run {
  id: string
  file: string             // the session file being written
  lines: string[]          // stream-json events, then a final { type: 'pt_done' }
  done: boolean
  listeners: Set<(line: string) => void>
  /** Its agent's process, detached (a turn that outlives the server); none for one run in-process. */
  proc?: Proc
  /** What it answers (for a page opened, or reloaded, while it runs: it shows it and follows it). */
  info?: { tree: string; node: string; prompt: string; model: string; started: string }
  /** Codex/Gemini: its chat, once its session has been read in. */
  tree?: string
  /** Stops it (the page's Stop): its own way, when not just its process ended (a queued send). */
  stop?: () => void
  emit: (line: string) => void
  /** The last event, { type: 'pt_done', ...end }; the run is kept a while for late listeners. */
  finish: (end: { code: number | null; turn?: string; error?: string }) => void
}
export const runs = new Map<string, Run>()
export const getRun = (id: string) => runs.get(id)

export function newRun(file: string, id: string = randomUUID()): Run {
  const run: Run = {
    id, file, lines: [], done: false, listeners: new Set(),
    emit: line => { run.lines.push(line); for (const f of run.listeners) f(line) },
    finish: end => {
      if (run.done) return
      run.done = true
      run.emit(JSON.stringify({ type: 'pt_done', ...end }))
      setTimeout(() => runs.delete(run.id), 10 * 60_000).unref()
    },
  }
  runs.set(run.id, run)
  return run
}

const parse = (l: string) => { try { return JSON.parse(l) } catch { return null } }

/** A new session holding `file`'s lines up to and including the line of `anchor`. */
export function branchSession(file: string, anchor: string): { file: string; sessionId: string } {
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  const idx = lines.findLastIndex(l => parse(l)?.uuid === anchor)
  if (idx < 0) throw new Error('that turn is not in its session file any more')
  const sessionId = randomUUID()
  const out = lines.slice(0, idx + 1).map(l => {
    const o = parse(l)
    if (!o) return null
    if ('sessionId' in o) o.sessionId = sessionId
    return JSON.stringify(o)
  }).filter(Boolean)
  const nf = join(dirname(file), `${sessionId}.jsonl`)
  writeFileSync(nf, out.join('\n') + '\n', { flag: 'wx' })
  return { file: nf, sessionId }
}

/** Has nothing been said after `anchor` in `file` (so the session can simply go on)? Later lines
 *  descending from it that aren't messages (a stop-hook summary, turn timing) don't count. */
export function isLeaf(file: string, anchor: string): boolean {
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  const below = new Set([anchor])
  for (const l of lines) {
    const o = parse(l)
    if (!o?.uuid || !below.has(o.parentUuid)) continue
    if (o.type === 'user' || o.type === 'assistant') return false
    below.add(o.uuid)
  }
  return lines.some(l => parse(l)?.uuid === anchor)
}

export interface SendReq { file: string; anchor: string; cwd?: string; text: string; model: string; branch: boolean; render?: boolean; effort?: string; perm?: string; rec?: Partial<RunRecord> }
/** `--effort` (Claude Code: low, medium, high, xhigh, max), when one was chosen. */
/** `--permission-mode`, when one was chosen in the prompt bar (else the project's settings decide). */
const modeArgs = (m?: string) => (m && /^(default|acceptEdits|auto|plan|bypassPermissions|dontAsk)$/.test(m) ? ['--permission-mode', m] : [])
const effortArgs = (e?: string) => (e && /^(low|medium|high|xhigh|max)$/.test(e) ? ['--effort', e] : [])

/** Where the server's address and token are (perms: a turn's permission questions are sent there). */
let permTokenFile = ''
export const setPermServer = (tokenFile: string) => { permTokenFile = tokenFile }
export const permServer = () => permTokenFile
const PERM_MCP = fileURLToPath(new URL('./permmcp.ts', import.meta.url))
/** The flags that send a turn's permission prompts to the page (permmcp.ts), so it never sits denied or stuck. */
function permFlags(run: string): string[] {
  if (!permTokenFile) return []
  const config = JSON.stringify({ mcpServers: { pt_perm: { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', PERM_MCP], env: { PT_TOKEN_FILE: permTokenFile, PT_RUN: run } } } })
  return ['--mcp-config', config, '--permission-prompt-tool', 'mcp__pt_perm__approve', '--permission-prompts', 'host']
}

/** The flags that offer the pt-render tools (SPEC §2.5) to a run. */
function renderFlags(on?: boolean): string[] {
  if (!on) return []
  const { config, allowed } = render.claudeConfig()
  return ['--mcp-config', config, '--allowedTools', allowed.join(','), '--append-system-prompt', render.INSTRUCTIONS]
}

/** Start `claude -p` on the session; `sync` re-imports the file (while it runs and when it ends) and
 *  returns the turn id the session now ends at. */
export function startRun(r: SendReq, sync: (file: string) => string | undefined): Run {
  if (!r.text.trim()) throw new Error('empty prompt')
  if (!CLAUDE_MODELS.some(m => m.id === r.model) && !/^claude-[\w.-]+$/.test(r.model)) throw new Error('unknown model')
  const branch = r.branch || !isLeaf(r.file, r.anchor)
  const s = branch ? branchSession(r.file, r.anchor) : { file: r.file, sessionId: basename(r.file, '.jsonl') }
  const run = newRun(s.file), emit = run.emit
  emit(JSON.stringify({ type: 'pt_start', branch, file: s.file }))

  const cwd = r.cwd && existsSync(r.cwd) ? r.cwd : homedir()
  // detached: it keeps going (and writing its session) if the server stops; see detach.ts
  const proc = launch(run.id, bin(), ['-p', '--resume', s.sessionId, '--model', r.model, ...effortArgs(r.effort), ...modeArgs(r.perm), '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...permFlags(run.id), ...renderFlags(r.render)],
    cwd, r.text, { kind: 'claude', file: s.file, ...r.rec })
  followClaude(run, proc, () => s.file, sync)
  return run
}

/** A Claude Code turn (begun here, or before a restart): its events to the run, its session synced
 *  while it runs and when it ends. `file()` finds the session file (undefined until it exists). */
export function followClaude(run: Run, proc: Proc, file: () => string | undefined, sync: (file: string) => string | undefined) {
  run.proc = proc
  proc.onLine(run.emit)
  const step = () => { const f = file(); return f ? sync(f) : undefined }
  const tick = setInterval(() => { try { step() } catch { /* mid-write */ } }, 1500)
  proc.onExit(code => {
    if (run.done) return
    clearInterval(tick)
    let turn: string | undefined
    try { turn = step() } catch { /* reported below */ }
    const err = proc.stderr()
    run.finish({ code, turn, error: code === null ? (turn ? undefined : 'it stopped before it finished') : code ? err.trim().split('\n').slice(-6).join('\n') || `exit ${code}` : !file() ? 'the session file did not appear' : undefined })
  })
}

// ---- seeded: Claude Code continuing a conversation it did not write (§1.3 case 3) -----------------

const projectsDir = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects')
/** Where `claude` writes session `id` run in `cwd` (its project folder is the path with every other
 *  character made a dash); failing that, wherever a file of that name turns up. */
export function sessionFile(id: string, cwd: string): string | undefined {
  const guess = join(projectsDir(), cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
  if (existsSync(guess)) return guess
  try {
    for (const d of readdirSync(projectsDir())) { const f = join(projectsDir(), d, `${id}.jsonl`); if (existsSync(f)) return f }
  } catch { /* no projects folder yet */ }
  return undefined
}

export interface SeedReq { prompt: string; cwd?: string; model: string; render?: boolean; effort?: string; perm?: string; rec?: Partial<RunRecord> }

/** A new `claude -p` session (a known id) whose first prompt is `prompt` (the transcript, then the
 *  user's prompt). `found(file)` is called once its session file exists, before each sync. */
export function startSeededRun(r: SeedReq, sync: (file: string) => string | undefined, found: (file: string) => void): Run {
  if (!CLAUDE_MODELS.some(m => m.id === r.model) && !/^claude-[\w.-]+$/.test(r.model)) throw new Error('unknown model')
  const sessionId = randomUUID()
  const cwd = r.cwd && existsSync(r.cwd) ? r.cwd : homedir()
  const run = newRun(''), emit = run.emit
  emit(JSON.stringify({ type: 'pt_start', branch: true, seeded: true }))
  const proc = launch(run.id, bin(), ['-p', '--session-id', sessionId, '--model', r.model, ...effortArgs(r.effort), ...modeArgs(r.perm), '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...permFlags(run.id), ...renderFlags(r.render)],
    cwd, r.prompt, { kind: 'claude', sessionId, ...r.rec })
  let file: string | undefined
  followClaude(run, proc, () => {
    if (!file) { file = sessionFile(sessionId, cwd); if (file) { run.file = file; found(file) } }
    return file
  }, sync)
  return run
}

// ---- drafts: prompts being written, kept until sent ---------------------------------------------

export interface Draft { key: string; parent: string; text: string; model: string; updated: string }

export class Drafts {
  private path: string
  private all: Record<string, Draft>
  constructor(home: string) {
    this.path = join(home, 'drafts.json')
    this.all = existsSync(this.path) ? (parse(readFileSync(this.path, 'utf8')) ?? {}) : {}
  }
  list() { return this.all }
  put(d: Draft) {
    const old = this.all[d.key]
    if (old && old.updated > d.updated) return old        // a newer save already arrived
    this.all[d.key] = d
    this.save()
    return d
  }
  remove(key: string) { delete this.all[key]; this.save() }
  private save() {
    const tmp = this.path + '.tmp'
    writeFileSync(tmp, JSON.stringify(this.all, null, 1))
    // (rename is atomic: a crash mid-write never loses the previous drafts)
    renameSync(tmp, this.path)
  }
}

/** A chat's title, as Claude Code writes one for its own sessions (headless ones get none): a few words
 *  from its opening prompt and reply, by a small model through the same `claude` (no tools, no session
 *  kept, no settings or hooks). null if it can't. */
export function aiTitle(prompt: string, reply: string): Promise<string | null> {
  const ask = `Write a short title (3 to 7 words, sentence case, no quotes or final period) for this conversation. Reply with the title only.\n\n<prompt>\n${prompt.slice(0, 3000)}\n</prompt>\n\n<reply>\n${reply.slice(0, 2000)}\n</reply>`
  return new Promise(ok => {
    let out = ''
    const child = spawn(bin(), ['-p', '--model', 'claude-haiku-5-5', '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--output-format', 'text'],
      { cwd: homedir(), stdio: ['pipe', 'pipe', 'ignore'], env: process.env })
    const t = setTimeout(() => child.kill(), 90_000)
    child.stdin.end(ask)
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d })
    child.on('error', () => { clearTimeout(t); ok(null) })
    child.on('close', code => {
      clearTimeout(t)
      const s = out.trim().split('\n').filter(Boolean).at(-1)?.replace(/^["'#*\s]+|["'.*\s]+$/g, '').slice(0, 90)
      ok(!code && s ? s : null)
    })
  })
}
