// What the list's ⋯ menu does to a file or a chat (SPEC §15): move it to the Trash, rename, duplicate,
// archive (a chat), and open it elsewhere (the file manager, its agent, the system's default app).
// Deleting never removes anything outright: files go to the system's Trash (on macOS 15+ through its
// own `trash`, so "Put Back" works), and the app waits 5 s before asking, so it can be undone without a trace.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import type { Tree } from '../../core/src/mod.ts'

/** A free name beside `p`: "name copy.ext", "name copy 2.ext", … */
function freeName(p: string, tag = 'copy'): string {
  const ext = statSync(p).isDirectory() ? '' : extname(p), stem = basename(p, ext), d = dirname(p)
  for (let i = 1; ; i++) { const q = join(d, `${stem} ${tag}${i > 1 ? ' ' + i : ''}${ext}`); if (!existsSync(q)) return q }
}

/** Into the Trash. */
export function trash(p: string): void {
  if (!isAbsolute(p) || !existsSync(p)) throw new Error(`nothing at ${p}`)
  if (process.platform === 'darwin' && existsSync('/usr/bin/trash')) {     // macOS 15+: the system's own (Put Back works; no Finder permission)
    const r = spawnSync('/usr/bin/trash', [p], { encoding: 'utf8', timeout: 20_000 })
    if (r.status === 0 && !existsSync(p)) return
  }
  const bin = process.platform === 'darwin' ? join(homedir(), '.Trash') : join(homedir(), '.local/share/Trash/files')
  mkdirSync(bin, { recursive: true })
  let to = join(bin, basename(p))
  if (existsSync(to)) to = join(bin, `${basename(p)} ${new Date().toISOString().replace(/[:.]/g, '-')}`)
  renameSync(p, to)
}

export function renameFile(p: string, name: string): string {
  if (!isAbsolute(p) || !existsSync(p)) throw new Error(`nothing at ${p}`)
  name = name.trim()
  if (!name || /[/\\]/.test(name) || name === '.' || name === '..') throw new Error('give a name without slashes')
  const to = join(dirname(p), name)
  if (to === p) return p
  if (existsSync(to)) throw new Error(`${name} is already there`)
  renameSync(p, to)
  return to
}

export function duplicate(p: string): string {
  if (!isAbsolute(p) || !existsSync(p)) throw new Error(`nothing at ${p}`)
  const to = freeName(p)
  if (statSync(p).isDirectory()) cpSync(p, to, { recursive: true }); else copyFileSync(p, to)
  return to
}

/** A chat's own files: its session files (each merged one) and Claude Code's folder of its subagents. */
export function chatFiles(trees: Tree[]): string[] {
  const out: string[] = []
  for (const t of trees) {
    const u = t.info.uri
    if (!u || !isAbsolute(u) || !existsSync(u) || !/\.jsonl$/.test(u)) continue
    out.push(u)
    const sub = u.replace(/\.jsonl$/, '')
    if (t.info.adapter === 'claude-code' && existsSync(sub) && statSync(sub).isDirectory()) out.push(sub)
  }
  return out
}

/** The sessions of a chat that hold nothing besides a fork and what other sessions also hold (never the
 *  chat's original, the first): deleting the fork deletes them. */
export function forkSessions(members: Tree[], inFork: (node: string) => boolean): Tree[] {
  let keep = [...members]
  const out: Tree[] = []
  for (const m of members.slice(1)) {
    const rest = keep.filter(x => x !== m), ids = [...m.nodes.keys()]
    const held = (n: string) => rest.some(x => x.nodes.has(n))
    if (ids.some(n => inFork(n) && !held(n)) && ids.every(n => inFork(n) || held(n))) { out.push(m); keep = rest }
  }
  return out
}

const osa = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** A command run in a new terminal window (macOS Terminal; elsewhere x-terminal-emulator). */
function inTerminal(cwd: string, cmd: string) {
  const line = `cd ${sh(cwd)} && ${cmd}`
  if (process.platform === 'darwin') spawn('osascript', ['-e', `tell application "Terminal" to do script "${osa(line)}"`, '-e', 'tell application "Terminal" to activate'], { detached: true, stdio: 'ignore' }).unref()
  else spawn('x-terminal-emulator', ['-e', 'sh', '-c', `${line}; exec $SHELL`], { detached: true, stdio: 'ignore' }).unref()
}

/** Open: `finder` shows it in the file manager; `default` opens a file in the system's app for it;
 *  `agent` resumes a chat in its own agent, in a terminal (claude --resume, codex resume). */
export function openIn(how: string, opts: { path?: string; tree?: Tree; cwd?: string }): string {
  const p = opts.path
  if (how === 'finder' || how === 'default') {
    if (!p || !existsSync(p)) throw new Error('it has no file here')
    const reveal = how === 'finder'
    const [cmd, args] = process.platform === 'darwin' ? ['open', reveal ? ['-R', p] : [p]]
      : process.platform === 'win32' ? ['explorer', reveal ? [`/select,${p}`] : [p]] : ['xdg-open', [reveal ? dirname(p) : p]]
    spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore' }).unref()
    return p
  }
  if (how === 'agent') {
    const t = opts.tree
    if (!t) throw new Error('only a chat opens in its agent')
    const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : homedir()
    if (t.info.adapter === 'claude-code' && t.info.uri) { const id = basename(t.info.uri, '.jsonl'); inTerminal(cwd, `claude --resume ${sh(id)}`); return `claude --resume ${id}` }
    const cx = (t.meta.codex as { session?: string } | undefined)?.session
    if (t.info.adapter === 'codex' && cx) { inTerminal(cwd, `codex resume ${sh(cx)}`); return `codex resume ${cx}` }
    throw new Error('this chat has no agent of its own to open in (it was made here)')
  }
  throw new Error(`no way to open in ${how}`)
}
