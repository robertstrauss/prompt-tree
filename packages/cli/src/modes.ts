// The two prompt modes that are not agents: the editor (a note, saved as a turn, sent to no one) and
// the shell (the user's default shell runs the text in the chat's folder; command and output are
// one node, a code block with its output). Both write under the turn they were sent from, like a
// local model's reply, so they are branches of the tree they came from; with no turn (a new chat),
// they start a tree of their own.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { ulid, type Node, type Store } from '../../core/src/mod.ts'
import { newRun, type Run } from './agent.ts'

export const EDITOR = 'editor', SHELL = 'shell'
export const EDITOR_PLAIN = 'editor:plain'          // a note kept as plain text, not markdown
export const isMode = (model: string) => model === EDITOR || model === EDITOR_PLAIN || model === SHELL

export interface ModeReq {
  store: Store
  tree: string                 // the store tree to write into
  anchor?: string              // the node to write under (none: a new tree's root)
  text: string
  content?: Node['content']    // a note: its blocks as they are (a copy of another node), instead of `text`
  cwd?: string                 // the shell's folder
  plain?: boolean              // a note: plain text, not markdown
  turnOf: (tree: string, node: string) => string | undefined
}

/** The editor: the text becomes a note, at once. */
export function startNote(r: ModeReq): Run {
  if (!r.content?.length && !r.text.trim()) throw new Error('empty note')
  const run = newRun('')
  const ts = new Date().toISOString()
  const node: Node = {
    id: ulid(ts), parents: r.anchor ? [r.anchor] : [], ts, kind: 'message', role: 'user', actor: { provider: 'user', agent: EDITOR },
    content: r.content?.length ? r.content : [{ t: 'text', md: r.text }], source: { adapter: 'prompt-tree', uri: EDITOR }, ...(r.cwd || r.plain ? { meta: { ...(r.cwd ? { cwd: r.cwd } : {}), ...(r.plain ? { format: 'plain' } : {}) } } : {}),
  }
  r.store.append(r.tree, [{ e: 'node', node }])
  run.finish({ code: 0, turn: r.turnOf(r.tree, node.id) })
  return run
}

/** The shell: `$SHELL -c text` in the folder; output streams as { type: 'pt_text', text } (all of it so far). */
export function startShell(r: ModeReq): Run {
  const cmd = r.text.replace(/\n+$/, '')
  if (!cmd.trim()) throw new Error('empty command')
  const cwd = r.cwd && existsSync(r.cwd) ? r.cwd : homedir()
  const sh = process.env.SHELL || '/bin/zsh'
  const run = newRun('')
  run.emit(JSON.stringify({ type: 'pt_start', model: SHELL, cwd }))
  const t0 = new Date().toISOString(), started = Date.now()
  const child = spawn(sh, ['-c', cmd], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TERM: 'dumb' } })
  let out = ''
  const add = (d: Buffer) => { out = (out + d.toString('utf8')).slice(-200_000); run.emit(JSON.stringify({ type: 'pt_text', text: out })) }
  child.stdout.on('data', add); child.stderr.on('data', add)
  const kill = setTimeout(() => { out += '\n[stopped after 10 minutes]'; child.kill('SIGTERM') }, 10 * 60_000)
  const done = (code: number | null, err?: Error) => {
    clearTimeout(kill)
    if (err) out += (out ? '\n' : '') + err.message
    const node: Node = {
      id: ulid(t0), parents: r.anchor ? [r.anchor] : [], ts: t0, kind: 'message', role: 'user', actor: { provider: 'user', agent: SHELL },
      content: [{ t: 'code', lang: 'shell', src: cmd, run: { runtime: 'shell', cwd }, outputs: [{ t: 'text', md: out }] }],
      source: { adapter: 'prompt-tree', uri: SHELL }, meta: { cwd, shell: sh, exit: code, ms: Date.now() - started },
    }
    r.store.append(r.tree, [{ e: 'node', node }])
    run.finish({ code, turn: r.turnOf(r.tree, node.id), ...(code ? { exit: code } : {}) })
  }
  child.on('error', e => done(null, e))
  child.on('close', code => done(code))
  return run
}
