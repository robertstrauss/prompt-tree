// Folders that moved. Agents record the absolute folder a session ran in (Claude Code in every line's
// `cwd`, and in its project folder's name under ~/.claude/projects; Codex in session_meta), and never
// update it when the folder is moved or renamed. A chat whose folder is gone would then sit under a
// folder that no longer exists, and never in the file list of the one it is now in.
//
// A missing folder is looked for by its name: the first missing part of its path (its deepest
// ancestor that still exists, plus one) is searched for under the home folder (6 levels; hidden,
// library, build and conda folders skipped). Of the folders of that name where the rest of the path
// also exists, those nested in another are dropped, then project roots (.git, pyproject.toml, …) are
// preferred; if one is left, that is where it went. What was found is kept in
// `<store>/moves.json` (`{ "old path": "new path" | null }`), which can be edited by hand.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const SKIP = new Set(['node_modules', 'Library', 'Applications', '.git', 'dist', 'build', '.venv', 'venv', '__pycache__', '.Trash', 'site-packages', 'miniforge3', 'miniconda3', 'anaconda3', 'mambaforge', 'micromamba'])

export function relocator(storeDir: string, home = homedir()) {
  const file = join(storeDir, 'moves.json')
  let moves: Record<string, string | null> = {}
  try { moves = JSON.parse(readFileSync(file, 'utf8')) } catch { /* none yet */ }
  const save = () => { try { writeFileSync(file, JSON.stringify(moves, null, 2) + '\n') } catch { /* read-only */ } }

  /** The first missing part of a path: [the missing folder, the rest below it]; null if it exists. */
  const split = (p: string): [string, string] | null => {
    let a = p
    while (!existsSync(a)) { const up = dirname(a); if (up === a) return null; if (existsSync(up)) return [a, p.slice(a.length)]; a = up }
    return null
  }

  /** Where each name is found under home, in one walk. */
  const find = (names: Set<string>) => {
    const out = new Map<string, string[]>()
    let seen = 0
    const walk = (d: string, left: number) => {
      if (seen++ > 300_000) return
      let es
      try { es = readdirSync(d, { withFileTypes: true }) } catch { return }
      for (const e of es) {
        if (!e.isDirectory() || e.name.startsWith('.') || SKIP.has(e.name)) continue
        const p = join(d, e.name)
        if (names.has(e.name)) (out.get(e.name) ?? out.set(e.name, []).get(e.name)!).push(p)
        if (left > 0) walk(p, left - 1)
      }
    }
    walk(home, 6)
    return out
  }

  /** Resolve the folders not seen before (one walk for all of them). */
  const learn = (paths: string[]) => {
    const todo = paths.filter(p => !(p in moves) && p.startsWith(home + '/') && !existsSync(p))
    if (!todo.length) return
    const parts = new Map(todo.map(p => [p, split(p)]))
    const found = find(new Set([...parts.values()].filter(Boolean).map(s => basename(s![0]))))
    for (const p of todo) {
      const s = parts.get(p)
      if (!s) { moves[p] = null; continue }
      // where the rest of the path exists too; not one nested in another (a package named after its
      // project); then a project's root over other folders of that name
      let cands = (found.get(basename(s[0])) ?? []).filter(c => c !== s[0] && existsSync(c + s[1]))
      cands = cands.filter(c => !cands.some(o => o !== c && c.startsWith(o + '/')))
      if (cands.length > 1) {
        const roots = cands.filter(c => ['.git', 'pyproject.toml', 'package.json', 'Cargo.toml', 'Project.toml'].some(f => existsSync(join(c, f))))
        if (roots.length) cands = roots
      }
      const pick = cands.length === 1 ? cands[0] : null
      moves[p] = pick ? pick + s[1] : null
    }
    save()
  }

  return {
    learn,
    /** The folder now: itself if it exists, else where it moved (if known), else itself. */
    where: (p: string) => (existsSync(p) ? p : moves[p] ?? p),
  }
}
