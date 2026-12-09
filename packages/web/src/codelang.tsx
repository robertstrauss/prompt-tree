// Code: a language's parser by name (for highlighting a preview and for the editor), a highlighted
// <pre> for previews, and the script editor: a CodeMirror field, editable as soon as it is clicked,
// that saves into its file as you type (SPEC §17).
import { useEffect, useMemo, useRef, type ReactElement } from 'react'
import { EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap, drawSelection, highlightActiveLine } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { syntaxHighlighting, indentOnInput, bracketMatching, StreamLanguage, LanguageSupport, type Language } from '@codemirror/language'
import { classHighlighter, highlightTree } from '@lezer/highlight'
import { python } from '@codemirror/lang-python'
import { cpp } from '@codemirror/lang-cpp'
import { javascript } from '@codemirror/lang-javascript'
import { rust } from '@codemirror/lang-rust'
import { java } from '@codemirror/lang-java'
import { go } from '@codemirror/lang-go'
import { json } from '@codemirror/lang-json'
import { yaml } from '@codemirror/lang-yaml'
import { sql } from '@codemirror/lang-sql'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { markdown } from '@codemirror/lang-markdown'
import { julia } from '@codemirror/legacy-modes/mode/julia'
import { r } from '@codemirror/legacy-modes/mode/r'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { lua } from '@codemirror/legacy-modes/mode/lua'
import { ruby } from '@codemirror/legacy-modes/mode/ruby'
import { octave } from '@codemirror/legacy-modes/mode/octave'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { haskell } from '@codemirror/legacy-modes/mode/haskell'
import { swift } from '@codemirror/legacy-modes/mode/swift'
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile'
import { cmake } from '@codemirror/legacy-modes/mode/cmake'
import { properties } from '@codemirror/legacy-modes/mode/properties'
import { clojure } from '@codemirror/legacy-modes/mode/clojure'
import { oCaml } from '@codemirror/legacy-modes/mode/mllike'
import { csharp, kotlin, scala, dart } from '@codemirror/legacy-modes/mode/clike'

const legacy = (m: Parameters<typeof StreamLanguage.define>[0]) => () => new LanguageSupport(StreamLanguage.define(m))
const LANGS: Record<string, () => LanguageSupport> = {
  python, py: python, c: cpp, cpp, 'c++': cpp, javascript, js: javascript, jsx: () => javascript({ jsx: true }),
  typescript: () => javascript({ typescript: true }), ts: () => javascript({ typescript: true }), tsx: () => javascript({ typescript: true, jsx: true }),
  rust, rs: rust, java, go, json, yaml, yml: yaml, sql, html, xml: html, css, markdown, md: markdown,
  julia: legacy(julia), jl: legacy(julia), r: legacy(r), shell: legacy(shell), sh: legacy(shell), bash: legacy(shell), zsh: legacy(shell), console: legacy(shell),
  lua: legacy(lua), ruby: legacy(ruby), rb: legacy(ruby), matlab: legacy(octave), octave: legacy(octave), toml: legacy(toml), latex: legacy(stex), tex: legacy(stex),
  haskell: legacy(haskell), swift: legacy(swift), dockerfile: legacy(dockerFile), cmake: legacy(cmake), properties: legacy(properties), ini: legacy(properties),
  clojure: legacy(clojure), ocaml: legacy(oCaml), csharp: legacy(csharp), cs: legacy(csharp), kotlin: legacy(kotlin), scala: legacy(scala), dart: legacy(dart),
}
const made = new Map<string, LanguageSupport | null>()
export function langSupport(name?: string): LanguageSupport | null {
  const k = (name ?? '').toLowerCase()
  if (!made.has(k)) made.set(k, LANGS[k]?.() ?? null)
  return made.get(k)!
}

/** Highlighted spans of `src`, by the language's parser (lezer's tok-* classes); plain text if unknown. */
export function Highlighted({ src, lang }: { src: string; lang?: string }) {
  const parts = useMemo(() => {
    const L: Language | undefined = langSupport(lang)?.language
    if (!L) return [src]
    const out: (string | ReactElement)[] = []
    let at = 0
    try {
      highlightTree(L.parser.parse(src), classHighlighter, (from, to, cls) => {
        if (from > at) out.push(src.slice(at, from))
        out.push(<span key={from} className={cls}>{src.slice(from, to)}</span>)
        at = to
      })
    } catch { return [src] }
    if (at < src.length) out.push(src.slice(at))
    return out
  }, [src, lang])
  return <code className="hl">{parts}</code>
}

/** A script's part, editable in place: typing saves into the file (after a pause, and when it is left). */
export function ScriptEditor({ src, lang, onSave }: { src: string; lang?: string; onSave: (text: string) => Promise<unknown> }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const saved = useRef(src), timer = useRef(0)
  const save = useRef(onSave); save.current = onSave
  useEffect(() => {
    const flush = () => {
      clearTimeout(timer.current)
      const t = view.current?.state.doc.toString()
      if (t === undefined || t === saved.current) return
      saved.current = t
      save.current(t).catch(() => {})
    }
    const L = langSupport(lang)
    const exts: Extension[] = [
      history(), drawSelection(), indentOnInput(), bracketMatching(), highlightActiveLine(), EditorState.tabSize.of(4),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      syntaxHighlighting(classHighlighter), ...(L ? [L] : []),
      EditorView.updateListener.of(u => { if (u.docChanged) { clearTimeout(timer.current); timer.current = window.setTimeout(flush, 700) } }),
      EditorView.domEventHandlers({ blur: () => { flush(); return false }, keydown: e => { e.stopPropagation(); return false } }),
    ]
    const v = new EditorView({ parent: host.current!, state: EditorState.create({ doc: src, extensions: exts }) })
    view.current = v
    return () => { flush(); v.destroy(); view.current = null }
  }, [lang])                                          // eslint-disable-line react-hooks/exhaustive-deps
  // the file changed elsewhere (or this part was split): shown, unless it is being typed in
  useEffect(() => {
    const v = view.current
    if (!v || v.hasFocus || src === v.state.doc.toString()) return
    saved.current = src
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: src } })
  }, [src])
  return <div className="script-ed" ref={host} />
}
