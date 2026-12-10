// Editing in place (SPEC §2.4): an element's message becomes the rich editor right where it is drawn,
// markdown and LaTeX typeset as they are typed; code (a command, a widget's HTML, a code block) is the
// code editor in its language. ⌘↵ saves, Esc cancels. Saving an agent's message makes a sibling with
// the edit, a new branch (the original is never changed); what the user wrote is rewritten in place.
import { useEffect, useRef, useState } from 'react'
import { syntaxHighlighting } from '@codemirror/language'
import { classHighlighter } from '@lezer/highlight'
import type { EditorView } from '@codemirror/view'
import { createEditor } from './editor.ts'
import { langSupport } from './codelang.tsx'
import { rewriteNode, runCode, saveEdit, type RunOut } from './api.ts'
import type { Block } from '../../core/src/types.ts'
import type { EditOpen } from './Source.tsx'

const RUNNABLE = /^(python|py|js|javascript|sh|bash|shell|zsh)$/i

/** `onDone(turn)`: saved as a new branch at `turn`; undefined: saved in place; null: cancelled. */
export function InlineEdit({ e, block, onDone }: { e: EditOpen; block: Block; onDone: (turn?: string | null) => void }) {
  const host = useRef<HTMLDivElement>(null)
  // a text block is edited whole (an equation or a table inside it is edited where it stands in the text)
  const text = block.t === 'text'
  const from = text ? block.md : e.source
  const [cur, setCur] = useState(from)
  const C = useRef(cur); C.current = cur
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [run, setRun] = useState<{ busy?: boolean; r?: RunOut; for?: string; error?: string } | null>(null)
  const lang = e.kind === 'widget' ? 'html' : e.lang ?? ''
  const runnable = !text && e.kind === 'code' && RUNNABLE.test(lang)

  const save = async () => {
    if (C.current === from) { onDone(null); return }
    setSaving(true); setErr(null)
    try {
      if (e.rewrite) { await rewriteNode({ tree: e.tree, node: e.node, block: e.block, from, to: C.current }); onDone(undefined); return }
      const r = run?.r && run.for === C.current ? run.r : undefined
      const out = await saveEdit({ tree: e.tree, node: e.node, block: e.block, from, to: C.current, run: r })
      onDone(out.turn ?? undefined)
    } catch (x) { setErr((x as Error).message); setSaving(false) }
  }
  const saveRef = useRef(save); saveRef.current = save
  const cancel = useRef(() => onDone(null)); cancel.current = () => onDone(null)

  useEffect(() => {
    const code = !text ? langSupport(lang) : null
    const v: EditorView = createEditor(host.current!, {
      doc: from, onChange: setCur, onSubmit: () => saveRef.current(),
      plain: !text, code: code ? [code, syntaxHighlighting(classHighlighter)] : !text ? [] : undefined,
      keys: [{ key: 'Escape', run: () => { cancel.current(); return true } }],
    })
    v.focus()
    v.dispatch({ selection: { anchor: v.state.doc.length } })
    host.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    return () => v.destroy()
  }, [])                                             // eslint-disable-line react-hooks/exhaustive-deps

  const doRun = () => {
    const src = C.current
    setRun({ busy: true })
    runCode({ lang, src, tree: e.tree, node: e.node }).then(r => setRun({ r, for: src }), x => setRun({ error: (x as Error).message }))
  }

  return (
    <div className={`inline-edit${text ? '' : ' code'}`} onClick={ev => ev.stopPropagation()} onPointerDown={ev => ev.stopPropagation()}>
      <div className="ie-field" ref={host} />
      {run && (run.error ? <div className="ie-err">{run.error}</div> : run.r && (
        <div className={`ie-out${run.r.code ? ' failed' : ''}`}>
          <div className="ie-out-head">{run.r.code === 0 ? 'ran' : `exit ${run.r.code ?? '?'}`} · {run.r.ms} ms{run.for !== cur ? ' · edited since' : ''}</div>
          <pre>{run.r.out || '(no output)'}</pre>
        </div>))}
      {err && <div className="ie-err">{err}</div>}
      <div className="ie-bar">
        <span className="ie-hint">{e.rewrite ? (e.kind === 'code' ? 'saving runs it again' : 'saved in place') : 'saved as a new branch; the original stays'} · ⌘↵ save · Esc cancel</span>
        {runnable && <button onClick={doRun} disabled={run?.busy}>{run?.busy ? 'Running…' : '▶ Run'}</button>}
        <button onClick={() => onDone(null)}>Cancel</button>
        <button className="primary" onClick={save} disabled={saving || cur === from}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  )
}
