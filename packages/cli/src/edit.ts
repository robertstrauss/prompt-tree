// Editing a rendered element's source (SPEC §2.4). The original message is never changed: the edit is
// a new node holding the message with that source replaced, beside the original (same parent,
// `meta.edit_of` naming it), so it is always a branch, and its context has the edit in place of the
// original rather than both. Code can be
// run first, under the session's working directory; the source can also be edited in an external
// editor, through a temporary file that is watched.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ulid, type Block, type Node, type RunSpec } from '../../core/src/mod.ts'

export interface EditReq { block: number; from: string; to: string; run?: RunResult & { runtime: RunSpec['runtime']; cwd?: string } }

/** The edited copy of `n`, as its sibling: the source `from` in block `block` replaced by `to`. */
export function editedNode(n: Node, e: EditReq, ts = new Date().toISOString()): Node {
  if (e.from === e.to) throw new Error('nothing changed')
  const content = n.content.map((b, i): Block => {
    if (i !== e.block) return b
    if (b.t === 'text') {
      const at = b.md.indexOf(e.from)
      if (at < 0) throw new Error('that source is not in the message any more')
      return { t: 'text', md: b.md.slice(0, at) + e.to + b.md.slice(at + e.from.length) }
    }
    if (b.t === 'code') {
      if (b.src !== e.from) throw new Error('that code is not in the message any more')
      return { ...b, src: e.to, ...(e.run ? { run: { ...b.run, runtime: e.run.runtime, ...(e.run.cwd ? { cwd: e.run.cwd } : {}) }, outputs: [{ t: 'text', md: e.run.out }] } : { outputs: undefined }) }
    }
    if (b.t === 'tool_use' && b.input && typeof (b.input as { widget_code?: unknown }).widget_code === 'string') {
      if ((b.input as { widget_code: string }).widget_code !== e.from) throw new Error('that widget is not in the message any more')
      return { ...b, id: `${b.id}-edit-${randomUUID().slice(0, 8)}`, input: { ...(b.input as object), widget_code: e.to } }
    }
    throw new Error('that element has no editable source')
  })
  if (n.content[e.block] === undefined) throw new Error('no such block')
  return {
    id: ulid(ts), parents: n.parents, ts, kind: n.kind, role: n.role, actor: { provider: 'user', agent: 'edit' }, content,
    source: { adapter: 'prompt-tree', uri: 'edit' },
    meta: { edit_of: n.id, edit: { block: e.block, from: e.from, to: e.to }, ...(n.meta?.cwd ? { cwd: n.meta.cwd } : {}),
            ...(e.run ? { run: { runtime: e.run.runtime, cwd: e.run.cwd, exit: e.run.code, output: e.run.out } } : {}) },
  }
}

// ---- running code -------------------------------------------------------------------------------

export interface RunResult { code: number | null; out: string; ms: number }
const RUNTIMES: Record<string, { runtime: RunSpec['runtime']; cmd: string[] }> = {
  python: { runtime: 'python', cmd: ['python3', '-'] }, py: { runtime: 'python', cmd: ['python3', '-'] },
  js: { runtime: 'js', cmd: ['node', '--input-type=module', '-'] }, javascript: { runtime: 'js', cmd: ['node', '--input-type=module', '-'] },
  sh: { runtime: 'shell', cmd: ['bash', '-s'] }, bash: { runtime: 'shell', cmd: ['bash', '-s'] }, shell: { runtime: 'shell', cmd: ['bash', '-s'] },
  zsh: { runtime: 'shell', cmd: ['zsh', '-s'] },
}
export const runtimeOf = (lang?: string) => (lang ? RUNTIMES[lang.toLowerCase()]?.runtime : undefined)

/** Run code (fed on stdin) in `cwd`, at most 60 s; stdout and stderr interleaved, the last 200 kB. */
export function runCode(lang: string, src: string, cwd?: string): Promise<RunResult & { runtime: RunSpec['runtime'] }> {
  const r = RUNTIMES[lang.toLowerCase()]
  if (!r) return Promise.reject(new Error(`can't run ${lang || 'this'} code here (python, js, sh)`))
  const dir = cwd && existsSync(cwd) ? cwd : homedir()
  const t0 = Date.now()
  return new Promise(ok => {
    const child = spawn(r.cmd[0], r.cmd.slice(1), { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    const add = (d: Buffer) => { out = (out + d.toString('utf8')).slice(-200_000) }
    child.stdout.on('data', add); child.stderr.on('data', add)
    const kill = setTimeout(() => { out += '\n[stopped after 60 s]'; child.kill('SIGKILL') }, 60_000)
    child.on('error', e => { clearTimeout(kill); ok({ runtime: r.runtime, code: null, out: String(e.message), ms: Date.now() - t0 }) })
    child.on('close', code => { clearTimeout(kill); ok({ runtime: r.runtime, code, out, ms: Date.now() - t0 }) })
    child.stdin.end(src)
  })
}

// ---- an external editor, through a watched temporary file -----------------------------------------

const EXT: Record<string, string> = { math: 'tex', 'inline-math': 'tex', table: 'md', message: 'md', widget: 'html', python: 'py', py: 'py', js: 'js', javascript: 'js', sh: 'sh', bash: 'sh', zsh: 'sh' }
export class ExternalEdits {
  private dir: string
  private files = new Map<string, string>()
  constructor(home: string) { this.dir = join(home, 'edits') }
  /** Write the source to a file and open it in the default editor for its type; returns its id. */
  open(text: string, kind: string, lang?: string): string {
    mkdirSync(this.dir, { recursive: true })
    const id = randomUUID()
    const file = join(this.dir, `${id.slice(0, 8)}.${EXT[lang ?? ''] ?? EXT[kind] ?? 'txt'}`)
    writeFileSync(file, text)
    this.files.set(id, file)
    spawn('open', ['-t', file], { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
    return id
  }
  read(id: string): { text: string; mtime: number; file: string } {
    const f = this.files.get(id)
    if (!f) throw new Error('no such file')
    return { text: readFileSync(f, 'utf8'), mtime: statSync(f).mtimeMs, file: f }
  }
}
