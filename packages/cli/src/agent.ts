// Sending a prompt (SPEC §1.3 case 1, §2.2): through the plain `claude` binary only, resuming the
// session the turn came from. Continuing at the end of a session appends to it; branching (from an
// earlier turn, or with another model) copies the session's lines up to that turn into a new session
// file and resumes that, so the original stays as it was and the importer sees a fork.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'

export const CLAUDE_MODELS = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
]

const bin = () => process.env.PT_CLAUDE ?? 'claude'
export const claudeAvailable = () =>
  !!process.env.PT_CLAUDE || (process.env.PATH ?? '').split(delimiter).some(d => d && existsSync(join(d, 'claude')))

export interface Run {
  id: string
  file: string             // the session file being written
  lines: string[]          // stream-json events, then a final { type: 'pt_done' }
  done: boolean
  listeners: Set<(line: string) => void>
  emit: (line: string) => void
  /** The last event, { type: 'pt_done', ...end }; the run is kept a while for late listeners. */
  finish: (end: { code: number | null; turn?: string; error?: string }) => void
}
const runs = new Map<string, Run>()
export const getRun = (id: string) => runs.get(id)

export function newRun(file: string): Run {
  const run: Run = {
    id: randomUUID(), file, lines: [], done: false, listeners: new Set(),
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

export interface SendReq { file: string; anchor: string; cwd?: string; text: string; model: string; branch: boolean }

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
  const child = spawn(bin(), ['-p', '--resume', s.sessionId, '--model', r.model, '--output-format', 'stream-json', '--verbose'],
    { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: process.env })
  child.stdin.end(r.text)
  let buf = '', err = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (d: string) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) emit(l) }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (d: string) => { err = (err + d).slice(-4000) })
  const tick = setInterval(() => { try { sync(s.file) } catch { /* the file may be mid-write */ } }, 1500)
  const finish = (code: number | null, e?: Error) => {
    if (run.done) return
    clearInterval(tick)
    if (buf.trim()) emit(buf.trim())
    let turn: string | undefined
    try { turn = sync(s.file) } catch { /* reported below */ }
    run.finish({ code, turn, error: e ? e.message : code ? err.trim().split('\n').slice(-6).join('\n') || `exit ${code}` : undefined })
  }
  child.on('error', e => finish(null, e))
  child.on('close', code => finish(code))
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
