// A persistent shell per conversation (SPEC §2.4): one long-lived `$SHELL` process reads the commands
// typed in a chat's shell field, so `cd`, `export`, aliases and functions carry over from one command to
// the next, as in a terminal. Each command runs as `{ cmd } < /dev/null` (it can't swallow the commands
// after it), followed by a marker line with its exit code and the folder it left the shell in.
// A command run after an earlier turn (a branch, or a re-run) first `cd`s to where that turn left off.
// Tab completion uses bash's built-in `compgen` in that folder.
import { spawn, spawnSync, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

interface Session { child: ChildProcessWithoutNullStreams; pwd: string; buf: string; on?: (s: string) => void }
const sessions = new Map<string, Session>()
const chains = new Map<string, Promise<unknown>>()

function open(key: string, cwd: string): Session {
  const old = sessions.get(key)
  if (old && old.child.exitCode === null && !old.child.killed) return old
  const sh = process.env.SHELL || '/bin/zsh'
  const child = spawn(sh, ['-s'], { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat' } })
  const s: Session = { child, pwd: cwd, buf: '' }
  const data = (d: Buffer) => { s.buf += d.toString('utf8'); s.on?.(s.buf) }
  child.stdout.on('data', data); child.stderr.on('data', data)
  child.on('exit', () => { if (sessions.get(key) === s) sessions.delete(key); s.on?.(s.buf + '\n__PT_EXIT__') })
  child.on('error', () => {})
  sessions.set(key, s)
  return s
}

export interface ShellResult { out: string; code: number | null; pwd: string; ms: number }

/** Run `cmd` in the conversation's shell, starting in `cwd`; `onOut` gets all output so far. */
export function runIn(key: string, cmd: string, cwd: string | undefined, onOut?: (out: string) => void, limitMs = 10 * 60_000): Promise<ShellResult> {
  const dir = cwd && existsSync(cwd) ? cwd : homedir()
  const go = async (): Promise<ShellResult> => {
    // a command that doesn't parse (an unclosed quote) would swallow the marker: checked first
    const sh = process.env.SHELL || '/bin/zsh'
    const bad = spawnSync(sh, ['-n', '-c', cmd], { encoding: 'utf8', timeout: 3000 })
    if (bad.status) return { out: (bad.stderr || 'syntax error').replace(/^zsh:-c:/gm, 'zsh:'), code: bad.status, pwd: sessions.get(key)?.pwd ?? dir, ms: 0 }
    const s = open(key, dir)
    const tag = `__PT_${randomBytes(6).toString('hex')}__`
    const started = Date.now()
    s.buf = ''
    return new Promise<ShellResult>(resolve => {
      let done = false
      const finish = (r: ShellResult) => { if (done) return; done = true; clearTimeout(kill); s.on = undefined; resolve(r) }
      const clean = (b: string) => b.replace(new RegExp(`\\n?${tag}.*$`, 's'), '').replace(/\n?__PT_EXIT__$/, '')
      s.on = buf => {
        const m = new RegExp(`${tag} (\\d+) (.*)\\n`).exec(buf)
        if (m) { s.pwd = m[2]; return finish({ out: clean(buf), code: Number(m[1]), pwd: m[2], ms: Date.now() - started }) }
        if (buf.endsWith('__PT_EXIT__')) return finish({ out: clean(buf), code: s.child.exitCode ?? null, pwd: s.pwd, ms: Date.now() - started })
        onOut?.(clean(buf))
      }
      const kill = setTimeout(() => { s.buf += '\n[stopped after 10 minutes]'; s.child.kill('SIGTERM') }, limitMs)
      const pre = s.pwd !== dir ? `cd ${q(dir)} 2>/dev/null\n` : ''
      s.child.stdin.write(`${pre}{\n${cmd}\n} < /dev/null 2>&1\n__pt_ec=$?; printf '\\n${tag} %s %s\\n' "$__pt_ec" "$PWD"\n`)
    })
  }
  // one command at a time per conversation
  const p = (chains.get(key) ?? Promise.resolve()).then(go, go)
  chains.set(key, p)
  return p
}

/** Ctrl-C for the command running in a conversation's shell: its processes are interrupted (then, if
 *  they ignore that, ended); the shell itself stays, with its folder and variables. */
export function interrupt(key: string) {
  const s = sessions.get(key), pid = s?.child.pid
  if (!s || !pid) return
  execFile('pkill', ['-INT', '-P', String(pid)], () => {})
  // still running (a loop in the shell itself, or a program that ignores Ctrl-C): the shell goes, and
  // the next command opens a new one in the folder this one was in (its variables are lost)
  setTimeout(() => { if (s.on && s.child.exitCode === null) { s.buf += '\n[stopped]'; s.child.kill('SIGTERM') } }, 400)
}

/** Completions for the last word of `line`, run in `cwd`: commands for the first word, else paths. */
export function complete(line: string, cwd?: string): Promise<{ word: string; items: string[] }> {
  const word = /(?:^|\s)(\S*)$/.exec(line)?.[1] ?? ''
  const first = !/\S\s/.test(line.replace(/\S*$/, '') + ' ') || !line.trim().includes(' ')
  const dir = cwd && existsSync(cwd) ? cwd : homedir()
  // `~/x` completes as the home folder's; directories get a trailing slash
  const script = first && !word.includes('/')
    ? 'compgen -c -- "$1" | sort -u | head -200'
    : 'w="$1"; case "$w" in "~"*) w="$HOME${w#\\~}";; esac; compgen -f -- "$w" | head -200 | while IFS= read -r f; do [ -d "$f" ] && printf "%s/\\n" "$f" || printf "%s\\n" "$f"; done'
  return new Promise(resolve => {
    execFile('/bin/bash', ['-c', script, '_', word], { cwd: dir, timeout: 3000 }, (_e, out) => {
      let items = String(out ?? '').split('\n').filter(Boolean)
      if (word.startsWith('~')) items = items.map(f => (f.startsWith(homedir()) ? '~' + f.slice(homedir().length) : f))
      resolve({ word, items: [...new Set(items)].sort() })
    })
  })
}
