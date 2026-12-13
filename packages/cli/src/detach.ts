// Agent turns that outlive the server. Each is started detached (its own session: Ctrl-C or closing the
// server's terminal doesn't reach it) through /bin/sh, which reads the prompt from a file and writes the
// agent's output, its errors and finally its exit code to files beside a record of what it is:
//   <store>/runs/<id>.json   what it answers, how to find its session; .in  the prompt (removed at the end)
//   <id>.out  the agent's event stream   <id>.err  its errors   <id>.code  its exit code, once it ends
// The server follows .out by reading it (not a pipe the agent would die writing to), so it can stop and
// start again: on start it takes up every turn whose record has no .code yet (see serve.ts, reattach).
// The agents write their own session files all along, so nothing they do depends on the server.
import { spawn } from 'node:child_process'
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let dir = ''
/** Where turns are kept (the store's runs/ folder): set once by the server. */
export function setRunsDir(d: string) { dir = d; mkdirSync(d, { recursive: true, mode: 0o700 }) }
export const runsDir = () => dir

export interface RunRecord {
  id: string
  pid: number
  kind: 'claude' | 'codex' | 'gemini'
  cwd: string
  started: string
  /** Claude Code: its session file (a resumed one), or the id of a new one (found by sessionFile). */
  file?: string
  sessionId?: string
  /** Codex/Gemini: the session continued, and whether a copy of it (Codex fork). */
  session?: string
  fork?: boolean
  /** A chat started from another turn: linked below it once its session appears. */
  seeded?: { tree: string; node: string }
  /** A new chat: titled when it ends. */
  title?: boolean
  /** What it answers (for pages opened while it runs). */
  info?: { tree: string; node: string; prompt: string; model: string; started: string }
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }

export interface Proc {
  rec: RunRecord
  /** Each complete line of the agent's output, from the first (replayed when following one begun earlier). */
  onLine: (f: (line: string) => void) => void
  /** Once it has ended: its exit code (null: it ended without saying, e.g. it was killed). */
  onExit: (f: (code: number | null) => void) => void
  /** The end of what it wrote to stderr. */
  stderr: () => string
  /** Stop it (and what it started). */
  kill: () => void
}

/** Start `bin args` detached in `cwd`, `input` as its stdin. */
export function launch(id: string, bin: string, args: string[], cwd: string, input: string, rec: Omit<RunRecord, 'id' | 'pid' | 'cwd' | 'started'>): Proc {
  if (!dir) setRunsDir(join(tmpdir(), `prompt-tree-runs-${process.getuid?.() ?? 0}`))   // (no server: tests, one-off runs)
  const p = (x: string) => join(dir, `${id}.${x}`)
  writeFileSync(p('in'), input, { mode: 0o600 })
  writeFileSync(p('out'), '', { mode: 0o600 })
  writeFileSync(p('err'), '', { mode: 0o600 })
  const child = spawn('/bin/sh', ['-c', '"$@" <"$PT_IN" >>"$PT_OUT" 2>>"$PT_ERR"; c=$?; echo $c >"$PT_CODE.tmp" && mv "$PT_CODE.tmp" "$PT_CODE"; rm -f "$PT_IN"', 'sh', bin, ...args], {
    cwd, detached: true, stdio: 'ignore',
    env: { ...process.env, PT_IN: p('in'), PT_OUT: p('out'), PT_ERR: p('err'), PT_CODE: p('code') },
  })
  child.on('error', () => { if (!existsSync(p('code'))) writeFileSync(p('code'), '127\n') })
  child.unref()
  const full: RunRecord = { ...rec, id, pid: child.pid ?? 0, cwd, started: new Date().toISOString() }
  writeFileSync(p('json'), JSON.stringify(full, null, 2), { mode: 0o600 })
  return follow(full)
}

/** Follow a turn begun here or before a restart: its output from the start, then as it is written. */
export function follow(rec: RunRecord): Proc {
  const p = (x: string) => join(dir, `${rec.id}.${x}`)
  const lines = new Set<(l: string) => void>(), exits = new Set<(c: number | null) => void>()
  let pos = 0, part = '', ended = false, gone = 0
  const read = () => {
    let fd: number
    try { fd = openSync(p('out'), 'r') } catch { return }
    try {
      const size = fstatSync(fd).size
      if (size > pos) {
        const b = Buffer.alloc(size - pos)
        readSync(fd, b, 0, b.length, pos); pos = size
        part += b.toString('utf8')
        let i
        while ((i = part.indexOf('\n')) >= 0) { const l = part.slice(0, i).trim(); part = part.slice(i + 1); if (l) for (const f of lines) f(l) }
      }
    } finally { closeSync(fd) }
  }
  const end = (code: number | null) => {
    if (ended) return
    ended = true
    clearInterval(iv)
    read()
    if (part.trim()) for (const f of lines) f(part.trim())
    for (const f of exits) f(code)
  }
  const check = () => {
    read()
    if (existsSync(p('code'))) { const c = Number(readFileSync(p('code'), 'utf8').trim()); return end(Number.isFinite(c) && c >= 0 ? c : null) }
    // the shell gone without writing its code (killed): a moment's grace for the code file, then ended
    // (marked so, -1, so it isn't taken up again at the next start)
    if (!alive(rec.pid) && ++gone > 4) { try { writeFileSync(p('code'), '-1\n') } catch { /* read-only */ } end(null) }
  }
  const iv = setInterval(check, 50)            // (a stat a tick: text shows as it's written)
  // (lines are delivered from the start once someone listens: the first listener is added right away)
  return {
    rec,
    onLine: f => { lines.add(f); if (lines.size === 1) setImmediate(check) },
    onExit: f => { exits.add(f) },
    stderr: () => { try { return readFileSync(p('err'), 'utf8').slice(-4000) } catch { return '' } },
    kill: () => { try { process.kill(-rec.pid, 'SIGTERM') } catch { try { process.kill(rec.pid, 'SIGTERM') } catch { /* gone */ } } },
  }
}

/** Turns begun before this server started that have not ended (no exit code yet). Old finished ones are cleared. */
export function unfinished(): RunRecord[] {
  if (!dir) return []
  const out: RunRecord[] = []
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    const id = f.slice(0, -5), p = (x: string) => join(dir, `${id}.${x}`)
    let rec: RunRecord
    try { rec = JSON.parse(readFileSync(p('json'), 'utf8')) } catch { continue }
    if (existsSync(p('code'))) {
      // finished: its files kept a day (a page may still replay it), then removed
      try { if (Date.now() - statSync(p('code')).mtimeMs > 864e5) for (const x of ['json', 'in', 'out', 'err', 'code']) rmSync(p(x), { force: true }) } catch { /* in use */ }
      continue
    }
    out.push(rec)
  }
  return out
}

/** Turns still running now (records without an exit code whose process is alive). */
export function running(): RunRecord[] { return unfinished().filter(r => alive(r.pid)) }

/** Add to a turn's record (what it answers, once known). */
export function annotate(id: string, patch: Partial<RunRecord>) {
  const f = join(dir, `${id}.json`)
  try { writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), ...patch }, null, 2), { mode: 0o600 }) } catch { /* not a detached turn */ }
}
