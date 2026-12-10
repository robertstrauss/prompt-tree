// Keeping the store up to date with the files it reads, and writing edits back into them, through the
// source table (core/sources.ts). One mtime cache for every file: a file is read again only when it
// changed. Agents' sessions (Claude Code, Codex) are swept every few seconds once any were imported;
// workspace files (markdown, scripts) when their folder is listed or walked.
import { existsSync, readdirSync, statSync, watch as fsWatch, type FSWatcher } from 'node:fs'
import { basename, join } from 'node:path'
import { SOURCES, filePart, sourceForFile, type Node, type Source, type Store } from '../../core/src/mod.ts'

const SKIP = new Set(['node_modules', 'Library', 'Applications', '.git', 'dist', 'build', '.venv', 'venv', '__pycache__'])
const LIMIT: Record<string, number> = { markdown: 4_000_000, script: 1_000_000 }

export function syncer(store: Store) {
  const seen = new Map<string, number>()

  /** One file, by the source given (or the one its name says); the tree it is, if it changed. */
  const file = (f: string, src: Source | undefined = sourceForFile(f), force = false): string | null => {
    if (!src || !src.read) return null
    try {
      const st = statSync(f)
      if (!force && seen.get(f) === st.mtimeMs) return null
      seen.set(f, st.mtimeMs)
      if (!st.size || st.size > (LIMIT[src.adapter] ?? Infinity)) return null
      const r = src.read(store, f)
      return r.changed ? r.tree : null
    } catch { return null }                           // mid-write, unreadable, binary, or read elsewhere (PDFs)
  }

  /** Agents' sessions: every file whose time changed, for each source with anything imported. */
  // PT_NO_IMPORT (a demo store): only the files of chats it already has, never the rest of the agent's sessions
  let known: { count: number; files: Set<string> } | undefined
  const knownFiles = (ids: string[]) => {
    if (known?.count !== ids.length) {
      const files = new Set<string>()
      for (const id of ids) if (SOURCES.some(s => s.files && id.startsWith(s.prefix))) { try { const u = store.load(id).info.uri; if (u) files.add(u) } catch { /* unreadable */ } }
      known = { count: ids.length, files }
    }
    return known.files
  }
  const sessions = (): number => {
    const ids = store.treeIds()
    const only = process.env.PT_NO_IMPORT ? knownFiles(ids) : null
    let n = 0
    for (const src of SOURCES) {
      if (!src.files || !ids.some(id => id.startsWith(src.prefix))) continue
      let fs: string[] = []
      try { fs = src.files() } catch { continue }
      for (const f of fs) if ((!only || only.has(f)) && file(f, src)) n++
    }
    return n
  }

  /** Workspace files under a folder (markdown and scripts; PDFs are read by the browser). */
  const folder = (root: string, depth = 5, max = 1000): number => {
    let n = 0, count = 0, visited = 0
    const walk = (d: string, left: number) => {
      let es
      try { es = readdirSync(d, { withFileTypes: true }) } catch { return }
      for (const e of es) {
        if (count >= max || ++visited > 20_000 || e.name.startsWith('.')) continue
        const p = join(d, e.name)
        if (e.isDirectory()) { if (left > 0 && !SKIP.has(e.name)) walk(p, left - 1); continue }
        const src = e.isFile() ? sourceForFile(p) : undefined
        if (!src || src.adapter === 'pdf') continue
        count++
        if (file(p, src)) n++
      }
    }
    walk(root, depth)
    return n
  }

  /** A part of a file rewritten (`null`: removed), then the file read again. */
  const write = (n: Node, text: string | null) => {
    const fp = filePart(n)
    if (!fp) throw new Error('not a part of a file')
    fp.src.write!(fp.file, fp.anchor, text)
    file(fp.file, fp.src, true)
  }

  /** Text put into a file after one of its parts (`after` null: at the top); the node it became. */
  const insert = (tree: string, after: Node | null, text: string, src: Source, uri: string): Node | undefined => {
    if (!src.insert) throw new Error('nothing is inserted into this kind of file')
    const before = new Set(store.load(tree).nodes.keys())
    src.insert(uri, after?.source?.anchor ?? null, src.compose ? src.compose(text) : text)
    file(uri, src, true)
    const t = store.load(tree)
    // the new part; or, when it joined the part it follows (code into code), that part
    return [...t.nodes.values()].find(x => !before.has(x.id)) ?? (after ? t.nodes.get(after.id) : undefined)
  }

  /** Agents' session folders, watched: a file written shows within a fraction of a second (the sweep
   *  stays as the fallback). Only sources with something imported, as for the sweep. */
  const watchers: FSWatcher[] = []
  const queued = new Map<string, NodeJS.Timeout>()
  const watchSessions = () => {
    for (const src of SOURCES) {
      if (!src.watch) continue
      const dir = src.watch.dir()
      if (!existsSync(dir)) continue
      try {
        watchers.push(fsWatch(dir, { recursive: true }, (_ev, name) => {
          if (!name || !src.watch!.name.test(basename(String(name)))) return
          const ids = store.treeIds()
          if (!ids.some(id => id.startsWith(src.prefix))) return
          const f = join(dir, String(name))
          if (process.env.PT_NO_IMPORT && !knownFiles(ids).has(f)) return
          clearTimeout(queued.get(f))                  // a burst of writes: read once, 60 ms after the last
          queued.set(f, setTimeout(() => { queued.delete(f); file(f, src) }, 60))
        }))
      } catch { /* no recursive watching here: the sweep covers it */ }
    }
    return () => { for (const w of watchers.splice(0)) w.close() }
  }

  return { file, sessions, folder, write, insert, watchSessions }
}
export type Syncer = ReturnType<typeof syncer>
