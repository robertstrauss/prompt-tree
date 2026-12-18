// A persistent shell per conversation (SPEC §2.4): one long-lived `$SHELL` process reads the commands
// typed in a chat's shell field, so `cd`, `export`, aliases and functions carry over from one command to
// the next, as in a terminal. zsh and bash start as an interactive login shell (`-l -i`: the user's rc
// files, aliases and prompt are theirs), reading each command, NUL-separated, from a loop given with
// `-c` (so no prompt is echoed and nothing is kept in their history); their prompt, as the user set it,
// is worked out after each command (precmd hooks run, then $PROMPT expanded; bash's PS1). A shell
// whose rc files don't finish starting in 8 s, or another shell, is read plainly (`-s`), prompt `$ `.
// Each command runs as `{ cmd } < /dev/null` (it can't swallow the commands after it), followed by a
// marker line with its exit code and the folder it left the shell in.
// A command run after an earlier turn (a branch, or a re-run) first `cd`s to where that turn left off.
// Tab completion uses bash's built-in `compgen` in that folder.
import { spawn, spawnSync, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, hostname, userInfo } from 'node:os'
import { basename } from 'node:path'
import { randomBytes } from 'node:crypto'

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

interface Session {
  child: ChildProcessWithoutNullStreams; pwd: string; buf: string; on?: (s: string) => void
  loop: boolean                 // commands as NUL-separated chunks to the rc-loaded loop (else lines to `-s`)
  prompt?: string               // its prompt now (after the last command)
  ready: Promise<boolean>
}
const sessions = new Map<string, Session>()
const chains = new Map<string, Promise<unknown>>()
const shellPath = () => process.env.SHELL || '/bin/zsh'
const LOOP = 'while IFS= read -r -d "" __pt_c; do eval "$__pt_c"; done'
// its prompt, as the user's terminal would show it after a command that exited with $1
const PROMPT_FN: Record<'zsh' | 'bash', string> = {
  zsh: '__pt_ret() { return $1 }; __pt_prompt() { local f; for f in precmd $precmd_functions; do (( $+functions[$f] )) && { __pt_ret $1; $f; }; done >/dev/null 2>&1; __pt_ret $1; print -rnP -- "$PROMPT" }',
  bash: `__pt_prompt() { (exit $1); eval "$PROMPT_COMMAND" >/dev/null 2>&1; if ((BASH_VERSINFO[0]*100+BASH_VERSINFO[1] >= 404)); then (exit $1); eval 'printf %s "\${PS1@P}"'; else printf '\\001%s' "$PS1"; fi; }`,
}
/** Stops a shell (an interactive bash ignores SIGTERM). */
const end = (s: Session) => { try { s.child.kill('SIGHUP') } catch { /* gone */ } setTimeout(() => { if (s.child.exitCode === null) s.child.kill('SIGKILL') }, 500).unref() }

function start(key: string, cwd: string, loop: 'zsh' | 'bash' | null): Session {
  const child = spawn(shellPath(), loop ? ['-l', '-i', '-c', LOOP] : ['-s'], { cwd, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, TERM: loop ? 'xterm-256color' : 'dumb', PAGER: 'cat', GIT_PAGER: 'cat' } })
  const s: Session = { child, pwd: cwd, buf: '', loop: !!loop, ready: Promise.resolve(true) }
  const data = (d: Buffer) => { s.buf += d.toString('utf8'); s.on?.(s.buf) }
  child.stdout.on('data', data); child.stderr.on('data', data)
  child.on('exit', () => { if (sessions.get(key) === s) sessions.delete(key); s.on?.(s.buf + '\n__PT_EXIT__') })
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  return s
}

async function open(key: string, cwd: string): Promise<Session> {
  const old = sessions.get(key)
  if (old && old.child.exitCode === null && !old.child.killed) { await old.ready; if (sessions.get(key) === old) return old }
  const kind = /\/zsh$/.test(shellPath()) ? 'zsh' : /\/bash$/.test(shellPath()) ? 'bash' : null
  if (kind && !process.env.PT_PLAIN_SHELL) {
    const s = start(key, cwd, kind)
    sessions.set(key, s)
    // its rc files have run once it answers; what they printed (and "no job control") is not output
    s.ready = new Promise<boolean>(ok => {
      const t = setTimeout(() => ok(false), 8000)
      s.on = buf => { if (buf.includes('__PT_INIT__\n') || buf.endsWith('__PT_EXIT__')) { clearTimeout(t); ok(buf.includes('__PT_INIT__\n')) } }
      s.child.stdin.write(`${PROMPT_FN[kind]}\nprintf '\\n__PT_INIT__\\n'\0`)
    })
    if (await s.ready) { s.on = undefined; s.buf = ''; return s }
    s.on = undefined; end(s)
    if (sessions.get(key) === s) sessions.delete(key)
  }
  const s = start(key, cwd, null)
  sessions.set(key, s)
  return s
}

/** A prompt as printed: window-title and other OSC sequences out (its colours stay); bash before 4.4's
 *  PS1 (sent raw, marked \x01) expanded here. */
function promptText(raw: string, pwd: string): string {
  let p = raw.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b[()][A-Z0-9]/g, '')
  if (p.startsWith('\x01')) {
    const home = homedir(), tilde = pwd === home || pwd.startsWith(home + '/') ? '~' + pwd.slice(home.length) : pwd
    p = p.slice(1).replace(/\\(\[|\]|u|h|H|w|W|\$|n|e|\\|033|a)/g, (_, c: string) => ({ '[': '', ']': '', u: userInfo().username, h: hostname().split('.')[0], H: hostname(),
      w: tilde, W: pwd === home ? '~' : basename(pwd) || '/', $: process.getuid?.() === 0 ? '#' : '$', n: '\n', e: '\x1b', '033': '\x1b', '\\': '\\', a: '' } as Record<string, string>)[c])
  }
  return p
}

export interface ShellResult {
  out: string; code: number | null; pwd: string; ms: number
  /** The prompt the command was typed at, and the shell's prompt after it (none: a plain shell). */
  before?: string; prompt?: string
}

/** Run `cmd` in the conversation's shell, starting in `cwd`; `onOut` gets all output so far. */
export function runIn(key: string, cmd: string, cwd: string | undefined, onOut?: (out: string) => void, limitMs = 10 * 60_000): Promise<ShellResult> {
  const dir = cwd && existsSync(cwd) ? cwd : homedir()
  const go = async (): Promise<ShellResult> => {
    // a command that doesn't parse (an unclosed quote) would swallow the marker: checked first
    const bad = spawnSync(shellPath(), ['-n', '-c', cmd], { encoding: 'utf8', timeout: 3000 })
    if (bad.status) return { out: (bad.stderr || 'syntax error').replace(/^zsh:-c:/gm, 'zsh:'), code: bad.status, pwd: sessions.get(key)?.pwd ?? dir, ms: 0, before: sessions.get(key)?.prompt }
    const s = await open(key, dir)
    const tag = `__PT_${randomBytes(6).toString('hex')}__`
    const started = Date.now()
    const moved = s.pwd !== dir
    let before = moved ? undefined : s.prompt
    s.buf = ''
    return new Promise<ShellResult>(resolve => {
      let done = false
      const finish = (r: ShellResult) => { if (done) return; done = true; clearTimeout(kill); s.on = undefined; resolve(r) }
      // the prompt it was typed at (when it is worked out first), then the output, then the end's markers
      const B = new RegExp(`${tag}B([\\s\\S]*?)${tag}C\\n`)
      const body = (b: string) => {
        const m = B.exec(b)
        if (m) { before ??= promptText(m[1], dir); b = b.slice(m.index + m[0].length) } else if (b.includes(`${tag}B`)) return ''
        return b
      }
      const clean = (b: string) => b.replace(new RegExp(`\\n?${tag} [\\s\\S]*$`), '').replace(/\n?__PT_EXIT__$/, '')
      s.on = buf => {
        const b = body(buf), m = new RegExp(`${tag} (\\d+) (.*)\\n`).exec(b)
        if (m) {
          const p = s.loop ? new RegExp(`${tag}P([\\s\\S]*?)${tag}E\\n`).exec(b) : null
          if (s.loop && !p && !b.endsWith('__PT_EXIT__')) return
          s.pwd = m[2]
          if (p) s.prompt = promptText(p[1], m[2])
          return finish({ out: clean(b), code: Number(m[1]), pwd: m[2], ms: Date.now() - started, before, prompt: s.prompt })
        }
        if (buf.endsWith('__PT_EXIT__')) return finish({ out: clean(b), code: s.child.exitCode ?? null, pwd: s.pwd, ms: Date.now() - started, before })
        onOut?.(clean(b))
      }
      const kill = setTimeout(() => { s.buf += '\n[stopped after 10 minutes]'; end(s) }, limitMs)
      const pre = moved ? `cd ${q(dir)} 2>/dev/null\n` : ''
      const first = s.loop && before === undefined ? `printf '${tag}B'; __pt_prompt 0; printf '${tag}C\\n'\n` : ''
      const after = s.loop ? `; printf '${tag}P'; __pt_prompt $__pt_ec; printf '${tag}E\\n'` : ''
      s.child.stdin.write(`${pre}${first}{\n${cmd}\n} < /dev/null 2>&1\n__pt_ec=$?; printf '\\n${tag} %s %s\\n' "$__pt_ec" "$PWD"${after}\n${s.loop ? '\0' : ''}`)
    })
  }
  // one command at a time per conversation
  const p = (chains.get(key) ?? Promise.resolve()).then(go, go)
  chains.set(key, p)
  return p
}

/** The prompt a command typed now in `cwd` would get (null: a plain shell). Not waited for behind a
 *  command running there: the one it had. */
export async function promptAt(key: string, cwd: string | undefined): Promise<string | null> {
  const dir = cwd && existsSync(cwd) ? cwd : homedir(), s = sessions.get(key)
  if (s && s.child.exitCode === null && s.prompt !== undefined && (s.pwd === dir || s.on)) return s.prompt
  if (s?.on) return s.prompt ?? null
  const r = await runIn(key, ':', dir)
  return r.prompt ?? null
}

/** Ctrl-C for the command running in a conversation's shell: its processes are interrupted (then, if
 *  they ignore that, ended); the shell itself stays, with its folder and variables. */
export function interrupt(key: string) {
  const s = sessions.get(key), pid = s?.child.pid
  if (!s || !pid) return
  execFile('pkill', ['-INT', '-P', String(pid)], () => {})
  // still running (a loop in the shell itself, or a program that ignores Ctrl-C): the shell goes, and
  // the next command opens a new one in the folder this one was in (its variables are lost)
  setTimeout(() => { if (s.on && s.child.exitCode === null) { s.buf += '\n[stopped]'; end(s) } }, 400)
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

/** Every shell stopped (a test, the end of a one-off run). */
export function closeAll() { for (const s of sessions.values()) end(s); sessions.clear() }
