// Scripts and other text files as documents (SPEC §17): a file is a column whose nodes are its
// top-level scopes, in file order: each function, class or other top-level block, and the code between
// them (imports, constants, a script's main lines) as one node per stretch. The comments and decorators
// right above a definition go with it; blank lines after a node stay with it.
//
// How a scope ends depends on the language's family:
//  - indent (Python): at the next line that starts at column 0 (not a comment, not inside a string)
//  - brace (C, C++, JS/TS, Rust, Go, Java, R, shell, …): where the braces opened on its first lines close
//  - end (Julia, Ruby, Lua, MATLAB): at a line that is just `end` at column 0
//  - text (anything else): the whole file is one node
//
// The file is the source of truth, as with markdown notebooks: an edit made here is written into the
// file (writeUnit), then the file is read again. A node's id is its scope's key (a definition: its kind
// and name, and how many before it share them; code between: the definition it follows), so editing a
// function keeps its node.
import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname } from 'node:path'
import type { Event, Node } from '../types.ts'
import type { Store } from '../store.ts'
import { importId } from '../ulid.ts'

export const ADAPTER = 'script'
export const treeIdFor = (file: string) => `sc_${createHash('sha256').update(file).digest('hex').slice(0, 16)}`

type Family = 'indent' | 'brace' | 'end' | 'text'
interface Lang { lang: string; family: Family; line?: string; def: RegExp }

const BRACE_DEF = /^(?:export\s+|pub(?:\([^)]*\))?\s+|public\s+|private\s+|protected\s+|static\s+|async\s+|unsafe\s+|inline\s+|virtual\s+|template\s*<[^>]*>\s*|default\s+|abstract\s+|final\s+|extern\s+(?:"C"\s+)?)*/
const LANGS: Record<string, Lang> = {}
const add = (exts: string[], l: Lang) => { for (const e of exts) LANGS[e] = l }
add(['py', 'pyw', 'pyi'], { lang: 'python', family: 'indent', line: '#', def: /^(?:async\s+def|def|class)\b/ })
add(['c', 'h'], { lang: 'c', family: 'brace', line: '//', def: BRACE_DEF })
add(['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 'cu', 'cuh', 'ino'], { lang: 'cpp', family: 'brace', line: '//', def: BRACE_DEF })
add(['js', 'mjs', 'cjs', 'jsx'], { lang: 'javascript', family: 'brace', line: '//', def: BRACE_DEF })
add(['ts', 'mts', 'cts', 'tsx'], { lang: 'typescript', family: 'brace', line: '//', def: BRACE_DEF })
add(['rs'], { lang: 'rust', family: 'brace', line: '//', def: BRACE_DEF })
add(['go'], { lang: 'go', family: 'brace', line: '//', def: BRACE_DEF })
add(['java'], { lang: 'java', family: 'brace', line: '//', def: BRACE_DEF })
add(['kt', 'kts'], { lang: 'kotlin', family: 'brace', line: '//', def: BRACE_DEF })
add(['scala', 'sc'], { lang: 'scala', family: 'brace', line: '//', def: BRACE_DEF })
add(['swift'], { lang: 'swift', family: 'brace', line: '//', def: BRACE_DEF })
add(['cs'], { lang: 'csharp', family: 'brace', line: '//', def: BRACE_DEF })
add(['php'], { lang: 'php', family: 'brace', line: '//', def: BRACE_DEF })
add(['dart'], { lang: 'dart', family: 'brace', line: '//', def: BRACE_DEF })
add(['r', 'R'], { lang: 'r', family: 'brace', line: '#', def: /^/ })
add(['sh', 'bash', 'zsh'], { lang: 'shell', family: 'brace', line: '#', def: /^/ })
add(['css', 'scss', 'less'], { lang: 'css', family: 'brace', line: '//', def: /^/ })
add(['jl'], { lang: 'julia', family: 'end', line: '#', def: /^(?:(?:@\w+\s+)*(?:function|macro|struct|mutable\s+struct|abstract\s+type|primitive\s+type|module|baremodule|let|begin|quote|for|while|if|try)\b)/ })
add(['rb'], { lang: 'ruby', family: 'end', line: '#', def: /^(?:def|class|module|begin|if|unless|while|until|case)\b/ })
add(['lua'], { lang: 'lua', family: 'end', line: '--', def: /^(?:local\s+)?function\b|^(?:do|while|for|if)\b/ })
add(['m'], { lang: 'matlab', family: 'end', line: '%', def: /^(?:function|classdef)\b/ })
for (const [e, lang] of [['json', 'json'], ['yaml', 'yaml'], ['yml', 'yaml'], ['toml', 'toml'], ['sql', 'sql'], ['html', 'html'], ['htm', 'html'], ['xml', 'xml'],
  ['tex', 'latex'], ['bib', 'latex'], ['txt', 'text'], ['csv', 'text'], ['ini', 'properties'], ['cfg', 'properties'], ['conf', 'properties'], ['dockerfile', 'dockerfile'],
  ['makefile', 'shell'], ['mk', 'shell'], ['cmake', 'cmake'], ['nix', 'text'], ['hs', 'haskell'], ['ml', 'ocaml'], ['ex', 'elixir'], ['exs', 'elixir'], ['clj', 'clojure'], ['lean', 'text']] as const)
  LANGS[e] = { lang, family: 'text', def: /^$/ }

/** How a file is read, by its extension (or name: Makefile, Dockerfile); null if it is not text we take. */
export function langOf(file: string): Lang | null {
  const name = basename(file).toLowerCase()
  if (name === 'makefile') return LANGS.makefile
  if (name === 'dockerfile') return LANGS.dockerfile
  const e = extname(file).slice(1)
  return LANGS[e] ?? LANGS[e.toLowerCase()] ?? null
}
export const isScript = (file: string) => !!langOf(file) && !/\.md$/i.test(file)

export interface Unit { key: string; kind: 'def' | 'code'; name: string; start: number; end: number; text: string }

/** Per line: is it inside a string or a block comment at its start (so not a real line start), and the
 *  brace depth at its end. A small lexer: strings ("", '', ``, Python's triple quotes), line comments
 *  and block comments; good enough to find where top-level scopes begin and end. */
function scan(lines: string[], L: Lang) {
  const inside: boolean[] = [], depth: number[] = []
  let d = 0, str: string | null = null, block = false
  const lc = L.line ?? '//', py = L.lang === 'python', blockC = L.family === 'brace' && L.line === '//'
  for (const line of lines) {
    inside.push(!!str || block)
    for (let i = 0; i < line.length; i++) {
      const c = line[i], two = line.slice(i, i + 2), three = line.slice(i, i + 3)
      if (block) { if (two === '*/') { block = false; i++ } continue }
      if (str) {
        if (c === '\\') { i++; continue }
        if (str.length === 3 ? three === str : c === str) { i += str.length - 1; str = null }
        continue
      }
      if (line.startsWith(lc, i)) break
      if (blockC && two === '/*') { block = true; i++; continue }
      if (py && (three === '"""' || three === "'''")) { str = three; i += 2; continue }
      if (c === '"' || c === '`') { str = c; continue }
      if (c === "'") {                                   // a char or a string; not Rust's lifetime 'a
        if (L.lang === 'rust' && /^'[A-Za-z_]\w*(?!')/.test(line.slice(i)) && line[i + 2] !== "'") continue
        str = c; continue
      }
      if (L.family === 'brace') { if (c === '{') d++; else if (c === '}') d = Math.max(0, d - 1) }
    }
    if (str && str.length === 1 && str !== '`') str = null      // an unclosed quote ends with its line
    depth.push(d)
  }
  return { inside, depth }
}

/** The top-level scopes of a file, in order, covering every line (ranges are [start, end)). */
export function units(text: string, file: string): Unit[] {
  const L = langOf(file)
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()                    // the file's final newline
  if (!L || L.family === 'text' || !lines.length) return lines.length ? [{ key: 'all', kind: 'code', name: '', start: 0, end: lines.length, text: lines.join('\n') }] : []
  const { inside, depth } = scan(lines, L)
  const blank = (i: number) => !lines[i].trim()
  const comment = (i: number) => !!L.line && lines[i].trimStart().startsWith(L.line) || /^\s*(\/\*|\*|\*\/)/.test(lines[i]) && L.family === 'brace'
  const top = (i: number) => !inside[i] && !/^\s/.test(lines[i]) && !blank(i)
  // definitions: [first line (with the comments and decorators above), last line + 1, name]
  const defs: { s: number; e: number; name: string; kind: string }[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!top(i) || comment(i)) continue
    let e = -1
    if (L.family === 'indent') {
      if (lines[i].startsWith('@')) continue              // a decorator: taken with what it decorates
      if (!L.def.test(lines[i])) continue
      e = i + 1
      while (e < lines.length && (blank(e) || inside[e] || /^\s/.test(lines[e]) || /^[)\]}]/.test(lines[e]))) e++
    } else if (L.family === 'brace') {
      // a top-level statement whose braces open and close again over several lines
      const before = i ? depth[i - 1] : 0
      if (before !== 0) continue
      let j = i
      if (/^#/.test(lines[i]) && L.line === '//') continue      // a preprocessor line: a statement of its own
      while (j < lines.length && depth[j] === 0 && j < i + 6 && !/[;{}]\s*$/.test(lines[j].replace(/\/\/.*$/, '')) && !(j > i && (blank(j) || comment(j)))) j++
      if (j >= lines.length || depth[j] === 0) continue
      e = j + 1
      while (e < lines.length && depth[e - 1] > 0) e++
      if (e - i < 2) continue
    } else {
      if (!L.def.test(lines[i])) continue
      let k = i + 1, nest = 0
      for (; k < lines.length; k++) {
        if (inside[k]) continue
        if (/^end\b/.test(lines[k])) { if (!nest) break; nest-- }
        else if (!/^\s/.test(lines[k]) && L.def.test(lines[k])) nest++
      }
      if (k >= lines.length) continue
      e = k + 1
    }
    // the comments and decorators right above go with it
    let s = i
    while (s > 0 && !blank(s - 1) && !inside[s - 1] && (comment(s - 1) || (L.family === 'indent' && lines[s - 1].startsWith('@')) || /^#\[|^\s*\[\[|^@/.test(lines[s - 1])) && (!defs.length || s - 1 >= defs.at(-1)!.e)) s--
    const head = lines[i].replace(BRACE_DEF, '')
    const name = (L.family === 'indent' ? head.match(/^(?:async\s+)?(?:def|class)\s+(\w+)/)?.[1]
      : head.match(/(?:function|fn|func|def|class|struct|enum|trait|impl|interface|module|macro|type|namespace)\s+([\w:.]+)/)?.[1]
        ?? head.match(/([A-Za-z_][\w:~.]*)\s*(?:<-|=)\s*function\b/)?.[1]
        ?? head.match(/([A-Za-z_][\w:~]*)\s*\(/)?.[1]) ?? head.trim().slice(0, 30)
    const kind = (head.match(/^(?:async\s+)?(\w+)/)?.[1] ?? 'block').toLowerCase()
    defs.push({ s, e, name, kind })
    i = e - 1
  }
  // the scopes: the definitions, and the stretches of code between them; blank lines after a scope stay with it
  const out: Unit[] = [], seen = new Map<string, number>()
  const push = (kind: Unit['kind'], name: string, s: number, e: number, after: string) => {
    if (s >= e) return
    const base = kind === 'def' ? `${name}` : `@${after}`, n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    out.push({ key: `${kind}:${base}#${n}`, kind, name, start: s, end: e, text: lines.slice(s, e).join('\n') })
  }
  let at = 0, last = '^'
  for (const d of defs) {
    if (d.s > at) {                                       // code before it (its own blank lines: with what came before)
      let s = at
      while (s < d.s && blank(s)) s++
      if (s > at && out.length) { out.at(-1)!.end = s; out.at(-1)!.text = lines.slice(out.at(-1)!.start, s).join('\n') }
      push('code', '', s, d.s, last)
    }
    push('def', d.name, d.s, d.e, '')
    last = d.name
    at = d.e
  }
  if (at < lines.length) {
    let s = at
    while (s < lines.length && blank(s)) s++
    if (s > at && out.length) { out.at(-1)!.end = s; out.at(-1)!.text = lines.slice(out.at(-1)!.start, s).join('\n') }
    if (s < lines.length) push('code', '', s, lines.length, last)
    else if (out.length) { out.at(-1)!.end = lines.length; out.at(-1)!.text = lines.slice(out.at(-1)!.start).join('\n') }
  }
  return out
}

const nodeId = (file: string, key: string) => importId(new Date(0).toISOString(), ADAPTER, `${file}#${key}`)

/** Read a file into the store, or bring its tree up to date with it. */
export function importScript(store: Store, file: string): { tree: string; changed: number; units: number } {
  const L = langOf(file)
  if (!L) throw new Error('not a text file prompt-tree reads')
  const text = readFileSync(file, 'utf8')
  if (text.includes('\u0000')) throw new Error('a binary file')
  const us = units(text, file)
  const treeId = treeIdFor(file)
  const had = store.hasTree(treeId)
  const raw = had ? store.readEvents(treeId).events : []
  const ever = new Map<string, Node>()
  for (const e of raw) if (e.e === 'node' && !ever.has(e.node.id)) ever.set(e.node.id, e.node)
  const tree = had ? store.load(treeId) : null
  const st = statSync(file), now = new Date().toISOString(), t0 = (st.birthtimeMs || st.mtimeMs)
  const events: Event[] = []
  if (!had) events.push({ e: 'tree', tree: { id: treeId, adapter: ADAPTER, uri: file, created: new Date(t0).toISOString() } })
  const title = basename(file)
  if (!had || tree!.meta.title !== title) events.push({ e: 'meta', id: treeId, ts: now, set: { title, cwd: dirname(file), doc: { path: file, script: true, lang: L.lang } } })
  const want = new Set<string>()
  let prev: string | undefined
  us.forEach((u, i) => {
    const id = nodeId(file, u.key)
    want.add(id)
    const content: Node['content'] = [{ t: 'code', lang: L.lang, src: u.text.replace(/\s+$/, '') }]
    const cur = tree?.nodes.get(id)
    if (!ever.has(id)) {
      events.push({ e: 'node', node: { id, parents: prev ? [prev] : [], ts: new Date(t0 + i).toISOString(), kind: 'message', role: 'user', actor: { provider: 'user', agent: 'editor' },
        content, source: { adapter: ADAPTER, uri: file, anchor: u.key }, meta: { script_key: u.key, scope: u.kind === 'def' ? u.name : '' } } })
    } else {
      const set: Record<string, unknown> = {}
      if (!cur) set.deleted = null
      const was = cur ?? ever.get(id)!
      const src = (was.content.find(b => b.t === 'code') as { src: string } | undefined)?.src
      if (src !== (content[0] as { src: string }).src) set.content = content
      const p = cur?.parents[0]
      const pIsUnit = !p || tree?.nodes.get(p)?.source?.adapter === ADAPTER
      if ((prev ? p !== prev : !!p) && pIsUnit) set.parents = prev ? [prev] : []
      if (Object.keys(set).length) events.push({ e: 'meta', id, ts: now, set })
    }
    prev = id
  })
  for (const n of tree?.nodes.values() ?? []) if (n.source?.adapter === ADAPTER && !want.has(n.id)) events.push({ e: 'meta', id: n.id, ts: now, set: { deleted: true } })
  if (events.length) store.append(treeId, events)
  return { tree: treeId, changed: events.length, units: us.length }
}

/** Write a scope's new text into its file, keeping the blank lines after it (`null` removes it). */
export function writeUnit(file: string, key: string, src: string | null): void {
  const text = readFileSync(file, 'utf8')
  const u = units(text, file).find(x => x.key === key)
  if (!u) throw new Error('that part is not in the file any more')
  const lines = text.split('\n')
  const own = u.text.split('\n')
  let trail = 0
  while (trail < own.length && !own[own.length - 1 - trail].trim()) trail++
  const repl = src === null ? [] : [...src.replace(/\s+$/, '').split('\n'), ...Array(trail).fill('')]
  lines.splice(u.start, u.end - u.start, ...repl)
  writeFileSync(file, lines.join('\n'))
}

/** New code after a scope (`after` null: at the top), set off by a blank line on each side. */
export function insertUnit(file: string, after: string | null, src: string): void {
  const text = readFileSync(file, 'utf8')
  const lines = text.split('\n')
  const u = after === null ? null : units(text, file).find(x => x.key === after)
  if (after !== null && !u) throw new Error('that part is not in the file any more')
  let at = u ? u.end : 0
  while (at > 0 && at <= lines.length && !lines[at - 1].trim() && u && at > u.start + 1) at--      // after its own last line
  const body = src.replace(/\s+$/, '').split('\n')
  const def = /^(def|class|function|fn|async|struct|impl|module|macro)\b/.test(body[0] ?? '')
  const gap = def ? ['', ''] : ['']
  lines.splice(at, 0, ...(at > 0 ? gap : []), ...body, ...(at < lines.length ? gap : []))
  writeFileSync(file, lines.join('\n').replace(/\n{4,}/g, '\n\n\n'))
}
