// The prompt editor: markdown with a live preview in the manner of Obsidian. Headings and emphasis
// show styled, their marks hidden except on the line being edited; math shows typeset, and while the
// cursor is in an equation its LaTeX source shows above the typeset result (inline math: the source
// alone). Built on CodeMirror 6.
import { EditorState, RangeSetBuilder, StateEffect, StateField, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, drawSelection, WidgetType, keymap, placeholder as ph, type DecorationSet } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { tags as t } from '@lezer/highlight'
import katex from 'katex'
import { mathRanges } from './mathRanges.ts'

const macros: Record<string, string> = {}         // \newcommand / \def carry over between equations, as in a document

class MathWidget extends WidgetType {
  tex: string; display: boolean; at: number
  constructor(tex: string, display: boolean, at: number) { super(); this.tex = tex; this.display = display; this.at = at }
  eq(o: MathWidget) { return o.tex === this.tex && o.display === this.display && o.at === this.at }
  toDOM(view: EditorView) {
    const el = document.createElement(this.display ? 'div' : 'span')
    el.className = this.display ? 'cm-math cm-math-display' : 'cm-math'
    try {
      katex.render(this.tex, el, { displayMode: this.display, throwOnError: false, errorColor: 'inherit', strict: false, macros, globalGroup: true, trust: false })
    } catch { el.textContent = this.tex }
    // clicking the typeset equation puts the cursor in its source
    el.addEventListener('mousedown', e => {
      e.preventDefault()
      view.dispatch({ selection: { anchor: this.at } })
      view.focus()
    })
    return el
  }
  ignoreEvent() { return false }
}

function decorate(state: EditorState): DecorationSet {
  const doc = state.doc.toString()
  const sel = state.selection.ranges
  const touches = (a: number, b: number) => state.field(focused, false) && sel.some(r => r.from <= b && r.to >= a)
  const ds: Range<Decoration>[] = []

  // headings and emphasis: hide the marks away from the cursor
  const cursorLines = new Set(sel.map(r => state.doc.lineAt(r.head).number))
  syntaxTree(state).iterate({
    enter: n => {
      if (n.name === 'HeaderMark') {
        const line = state.doc.lineAt(n.from)
        if (cursorLines.has(line.number) && state.field(focused, false)) return
        const end = doc[n.to] === ' ' ? n.to + 1 : n.to
        if (n.from === line.from) ds.push(Decoration.replace({}).range(n.from, end))
      } else if (n.name === 'EmphasisMark' || n.name === 'StrikethroughMark') {
        const p = n.node.parent
        if (p && !touches(p.from, p.to)) ds.push(Decoration.replace({}).range(n.from, n.to))
      }
    },
  })

  for (const m of mathRanges(doc)) {
    const lineA = state.doc.lineAt(m.from), lineB = state.doc.lineAt(m.to)
    const ownLines = m.display && m.from === lineA.from && m.to === lineB.to
    const at = m.from + (doc.startsWith('$$', m.from) || doc.startsWith('\\[', m.from) ? 2 : doc[m.from] === '$' ? 1 : 0)
    if (touches(m.from, m.to)) {
      ds.push(Decoration.mark({ class: 'cm-math-src' }).range(m.from, m.to))
      if (m.display) ds.push(Decoration.widget({ widget: new MathWidget(m.tex, true, at), block: true, side: 1 }).range(lineB.to))
    } else {
      ds.push(Decoration.replace({ widget: new MathWidget(m.tex, m.display, at), block: ownLines }).range(m.from, m.to))
    }
  }
  ds.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide)
  const b = new RangeSetBuilder<Decoration>()
  let hidden = -1                                     // end of the last replaced range: skip what it covers
  for (const d of ds) {
    if (d.from < hidden) continue
    b.add(d.from, d.to, d.value)
    if (d.value.point && d.to > d.from) hidden = d.to
  }
  return b.finish()
}

// whether the editor has focus (unfocused, everything shows typeset)
const focused = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) => { for (const e of tr.effects) if (e.is(focusEffect)) return e.value; return v },
})
const focusEffect = StateEffect.define<boolean>()

const preview = StateField.define<DecorationSet>({
  create: decorate,
  update: (v, tr) => (tr.docChanged || tr.selection || tr.effects.some(e => e.is(focusEffect)) ? decorate(tr.state) : v),
  provide: f => EditorView.decorations.from(f),
})

const style = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.45em', fontWeight: '700' },
  { tag: t.heading2, fontSize: '1.25em', fontWeight: '700' },
  { tag: t.heading3, fontSize: '1.1em', fontWeight: '650' },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: '650' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.monospace, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.9em', background: 'var(--code-bg)', borderRadius: '3px' },
  { tag: [t.link, t.url], color: 'var(--accent)' },
  { tag: t.quote, color: 'var(--quote)' },
  { tag: [t.processingInstruction, t.meta], color: 'var(--faint)' },
])

export interface EditorOpts {
  doc: string
  placeholder?: string
  onChange: (text: string) => void
  onSubmit: () => void
  onFocus?: () => void
  onBlur?: () => void
  /** Plain text (code, LaTeX, HTML): no markdown styling or typeset math. */
  plain?: boolean
  /** A terminal's feel: a blinking block cursor, and ↵ submits (⇧↵ for a new line). */
  terminal?: boolean
  /** Code in a language (a script's): highlighted as the file is, monospace; implies plain. */
  code?: Extension[]
  /** Extra keys, before the defaults (the shell: ↑ history, Tab completion). */
  keys?: import('@codemirror/view').KeyBinding[]
}

export function createEditor(parent: HTMLElement, o: EditorOpts): EditorView {
  const extensions: Extension[] = [
    history(),
    ...(o.terminal ? [drawSelection({ cursorBlinkRate: 0 })] : []),
    keymap.of([
      ...(o.keys ?? []),
      { key: 'Mod-Enter', run: () => { o.onSubmit(); return true } },
      ...(o.terminal ? [{ key: 'Enter', run: () => { o.onSubmit(); return true } }] : []),
      { key: 'Escape', run: v => { v.contentDOM.blur(); return true } },
      ...defaultKeymap, ...historyKeymap, ...(o.terminal ? [] : [indentWithTab]),
    ]),
    ...(o.code ? o.code : []),
    ...(o.plain || o.code ? [EditorView.theme({ '.cm-content': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '12.5px' } })]
      : [markdown(), syntaxHighlighting(style), focused, preview]),
    EditorView.lineWrapping,
    ph(o.placeholder ?? ''),
    EditorView.updateListener.of(u => { if (u.docChanged) o.onChange(u.state.doc.toString()) }),
    EditorView.domEventHandlers({
      focus: (_, v) => { queueMicrotask(() => v.dispatch({ effects: focusEffect.of(true) })); o.onFocus?.() },
      blur: (_, v) => { queueMicrotask(() => v.dispatch({ effects: focusEffect.of(false) })); o.onBlur?.() },
    }),
  ]
  return new EditorView({ parent, state: EditorState.create({ doc: o.doc, extensions }) })
}
