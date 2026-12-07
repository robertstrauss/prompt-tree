// Git history for the sidebar (SPEC §6): the repositories sessions worked in, their commit graphs,
// diffs, and which turn made which commit (the `[branch abc1234] subject` line `git commit` prints).
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, basename } from 'node:path'
import type { Tree, Graph } from '../../core/src/mod.ts'
import type { SessionFacts } from '../../core/src/adapters/claudeCode.ts'

export interface Repo { root: string; name: string; groups: string[]; last_ts: string }
export interface Commit { sha: string; parents: string[]; ts: string; author: string; subject: string; refs: string
  add: number; del: number; files: number; created: string[]; createdN: number }

const git = (cwd: string, args: string[], max = 64 << 20) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: max, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 })

/** The repository a folder is in, keyed by its common git dir (worktrees count as their repository). */
const rootCache = new Map<string, string | null>()
export function repoOf(cwd: string | undefined): string | null {
  if (!cwd) return null
  if (rootCache.has(cwd)) return rootCache.get(cwd)!
  let root: string | null = null
  try {
    if (existsSync(cwd)) {
      const common = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim()
      root = basename(common) === '.git' ? dirname(common) : git(cwd, ['rev-parse', '--show-toplevel']).trim()
    }
  } catch { root = null }
  rootCache.set(cwd, root)
  return root
}

const cwdOf = (t: Tree) => (t.meta.cc as SessionFacts | undefined)?.cwd

export function repos(trees: Tree[], g: Graph): Repo[] {
  const by = new Map<string, Repo>()
  const lastOf = new Map<string, string>()
  for (const t of g.turns) if (t.last_ts > (lastOf.get(t.group) ?? '')) lastOf.set(t.group, t.last_ts)
  for (const t of trees) {
    const root = repoOf(cwdOf(t))
    const group = g.turns.find(x => x.tree === t.info.id)?.group
    if (!root || !group) continue
    const r = by.get(root) ?? by.set(root, { root, name: basename(root), groups: [], last_ts: '' }).get(root)!
    if (!r.groups.includes(group)) r.groups.push(group)
    const l = lastOf.get(group) ?? ''
    if (l > r.last_ts) r.last_ts = l
  }
  return [...by.values()].sort((a, b) => (a.last_ts < b.last_ts ? 1 : -1))
}

export function log(root: string, max = 3000): Commit[] {
  // each record: the fields, then --numstat lines (added, deleted, path) and --summary lines (create mode …)
  const out = git(root, ['log', '--all', '--date-order', `-n${max}`, '--numstat', '--summary', '--format=%x1e%H%x1f%P%x1f%ct%x1f%an%x1f%s%x1f%D'])
  return out.split('\x1e').filter(s => s.trim()).map(rec => {
    const [head, ...rest] = rec.split('\n')
    const [sha, parents, ct, author, subject, refs] = head.split('\x1f')
    let add = 0, del = 0, files = 0
    const created: string[] = []
    for (const l of rest) {
      const m = l.match(/^(\d+|-)\t(\d+|-)\t/)
      if (m) { files++; add += m[1] === '-' ? 0 : +m[1]; del += m[2] === '-' ? 0 : +m[2]; continue }
      const c = l.match(/^ create mode \d+ (.+)$/)
      if (c) created.push(c[1])
    }
    return { sha, parents: parents ? parents.split(' ') : [], ts: new Date(Number(ct) * 1000).toISOString(), author, subject, refs: refs ?? '',
             add, del, files, created: created.slice(0, 6), createdN: created.length }
  })
}

export function show(root: string, sha: string): string {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error('bad sha')
  const s = git(root, ['show', '-M', '--stat', '--patch', '--format=%H%n%an <%ae>%n%aI%n%n%B', sha])
  return s.length > 800_000 ? s.slice(0, 800_000) + '\n… (diff cut at 800 kB)\n' : s
}

/** A shell call that may have made commits: `git commit`, `cherry-pick`, `merge`, `rebase`, `revert`, `am`. */
export interface CommitCall { turn: string; group: string; repo: string | null; cmd: string; ts: number; end: number; shorts: string[] }

export function commitCalls(trees: Tree[], g: Graph): CommitCall[] {
  const out: CommitCall[] = []
  const COMMIT = /\bgit\b[^\n|;&]*\b(commit|cherry-pick|merge|rebase|revert|am)\b/
  const MADE = /^\[([^\]\s]+)(?: \(root-commit\))? ([0-9a-f]{7,40})\]/gm
  for (const t of trees) {
    const calls = new Map<string, CommitCall>()
    for (const n of t.nodes.values()) for (const b of n.content) {
      if (b.t !== 'tool_use') continue
      const c = (b.input as { command?: unknown } | null)?.command
      if (typeof c !== 'string' || !COMMIT.test(c)) continue
      const turn = g.turnAt(t.info.id, n.id)
      if (!turn) continue
      const ts = Date.parse(n.ts)
      calls.set(b.id, { turn, group: turn.slice(0, turn.lastIndexOf('/')), repo: repoOf(cwdOf(t)), cmd: c, ts, end: ts + 600_000, shorts: [] })
    }
    if (!calls.size) continue
    for (const n of t.nodes.values()) for (const b of n.content) {
      const call = b.t === 'tool_result' ? calls.get(b.for) : undefined
      if (!call || b.t !== 'tool_result') continue
      call.end = Date.parse(n.ts)
      const text = b.content.map(c => (c.t === 'text' ? c.md : '')).join('\n')
      for (const m of text.matchAll(MADE)) call.shorts.push(m[2])
    }
    out.push(...calls.values())
  }
  return out
}

export type LinkedCommit = Commit & { turn?: string; how?: 'sha' | 'subject' }

/** Which turn made each commit: its sha in the call's output, else its subject in the command of a
 *  call running at the commit's time (commits with `-q` print nothing). */
export function linkCommits(root: string, commits: Commit[], calls: CommitCall[]): LinkedCommit[] {
  const mine = calls.filter(c => c.repo === root || c.cmd.includes(root))
  const bySha = new Map<string, CommitCall>()
  for (const c of calls) for (const s of c.shorts) bySha.set(s, c)
  const norm = (x: string) => x.replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim()
  const cmds = mine.map(c => ({ c, text: norm(c.cmd) }))
  return commits.map(k => {
    for (let n = 7; n <= 12; n++) { const c = bySha.get(k.sha.slice(0, n)); if (c) return { ...k, turn: c.turn, how: 'sha' as const } }
    const t = Date.parse(k.ts), subj = norm(k.subject).slice(0, 60)
    if (subj.length < 6) return k
    const hit = cmds.find(({ c, text }) => t >= c.ts - 60_000 && t <= c.end + 120_000 && text.includes(subj))
    return hit ? { ...k, turn: hit.c.turn, how: 'subject' as const } : k
  })
}
