// The editor pane (SPEC §2.4): an element's source beside a live preview. Code can be run where its
// session worked; the source can be handed to an external editor (a watched file). Saving makes a
// sibling of the message holding the edited version, a new branch; the original is never changed.
import { useEffect, useRef, useState } from 'react'
import katex from 'katex'
import type { EditorView } from '@codemirror/view'
import { createEditor } from './editor.ts'
import { Md } from './md.tsx'
import { openExternal, readExternal, rewriteNode, runCode, saveEdit, type RunOut } from './api.ts'
import type { EditOpen } from './Source.tsx'

const RUNNABLE = /^(python|py|js|javascript|sh|bash|shell|zsh)$/i
const NAME: Record<string, string> = { math: 'Equation', 'inline-math': 'Equation', table: 'Table', code: 'Code', widget: 'Widget', message: 'Reply' }

function Preview({ e, text }: { e: EditOpen; text: string }) {
  const math = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!math.current) return
    try { katex.render(text, math.current, { displayMode: e.kind === 'math', throwOnError: false, strict: false }) } catch { math.current.textContent = text }
  }, [text, e.kind])
  if (e.kind === 'math' || e.kind === 'inline-math') return <div className="ep-math" ref={math} />
  if (e.kind === 'table') return <Md text={text} plain />
  if (e.kind === 'message') return <div className="ep-msg"><Md text={text} /></div>
  if (e.kind === 'widget') return <iframe className="ep-widget" sandbox="allow-scripts" srcDoc={text} title="widget preview" />
  return <pre className="ep-code"><code>{text}</code></pre>
}

export function EditorPane({ e, onClose, onSaved }: { e: EditOpen; onClose: () => void; onSaved: (turn?: string) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const [text, setText] = useState(e.source)
  const [run, setRun] = useState<{ busy?: boolean; r?: RunOut; for?: string; error?: string } | null>(null)
  const [ext, setExt] = useState<{ id: string; file?: string; mtime?: number } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const T = useRef(text); T.current = text
  const runnable = e.kind === 'code' && RUNNABLE.test(e.lang ?? '')

  const save = async () => {
    if (T.current === e.source) { setErr('Nothing changed.'); return }
    setSaving(true); setErr(null)
    try {
      if (e.rewrite) { await rewriteNode({ tree: e.tree, node: e.node, block: e.block, from: e.source, to: T.current }); onSaved(); return }
      const r = run?.r && run.for === T.current ? run.r : undefined          // a run of exactly what is saved
      const out = await saveEdit({ tree: e.tree, node: e.node, block: e.block, from: e.source, to: T.current, run: r })
      onSaved(out.turn)
    } catch (x) { setErr((x as Error).message); setSaving(false) }
  }
  const saveRef = useRef(save); saveRef.current = save

  useEffect(() => {
    const v = createEditor(host.current!, { doc: e.source, plain: e.kind !== 'message', onChange: setText, onSubmit: () => saveRef.current() })
    view.current = v
    requestAnimationFrame(() => v.focus())
    return () => v.destroy()
  }, [])                                             // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.stopImmediatePropagation(); onClose() } }
    addEventListener('keydown', k, true)
    return () => removeEventListener('keydown', k, true)
  }, [onClose])

  // an external editor: poll its file, and take its text whenever it is saved there
  useEffect(() => {
    if (!ext) return
    const t = setInterval(() => readExternal(ext.id).then(f => {
      if (f.mtime === ext.mtime) return
      setExt(x => x && { ...x, mtime: f.mtime, file: f.file })
      const v = view.current
      if (v && f.text !== v.state.doc.toString()) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: f.text } })
    }, () => {}), 800)
    return () => clearInterval(t)
  }, [ext?.id, ext?.mtime])                          // eslint-disable-line react-hooks/exhaustive-deps

  const doRun = () => {
    const src = T.current
    setRun({ busy: true })
    runCode({ lang: e.lang!, src, tree: e.tree, node: e.node }).then(r => setRun({ r, for: src }), x => setRun({ error: (x as Error).message }))
  }

  return (
    <div className="ep-back" onClick={onClose}>
      <div className="ep" onClick={ev => ev.stopPropagation()} onPointerDown={ev => ev.stopPropagation()}>
        <div className="ep-head">
          <b>{NAME[e.kind] ?? 'Source'}</b>{e.lang && <span className="ep-lang">{e.lang}</span>}
          <span className="ep-note">{e.rewrite ? (e.kind === 'code' ? 'Saving rewrites this command and runs it again.' : 'Saving rewrites this note.') : 'Saving makes a new branch with this edit; the original stays.'}</span>
          {runnable && <button onClick={doRun} disabled={run?.busy} title="Run it where its session worked">{run?.busy ? 'Running…' : '▶ Run'}</button>}
          <button onClick={() => openExternal({ text: T.current, kind: e.kind, lang: e.lang }).then(r => setExt({ id: r.id }), x => setErr((x as Error).message))}
            title="Open in your default text editor; saving there updates this">External editor</button>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={save} disabled={saving || text === e.source} title={e.rewrite ? 'Save (⌘↵)' : 'Save as a new branch (⌘↵)'}>{saving ? 'Saving…' : e.rewrite ? 'Save' : 'Save as branch'}</button>
        </div>
        {ext && <div className="ep-ext">Editing in an external editor{ext.file ? `: ${ext.file}` : ''}. Saves there show here.</div>}
        {err && <div className="ep-err">{err}</div>}
        <div className="ep-body">
          <div className="ep-src" ref={host} />
          <div className="ep-preview">
            <Preview e={e} text={text} />
            {run && (run.error ? <div className="ep-err">{run.error}</div> : run.r && (
              <div className={`ep-out${run.r.code ? ' failed' : ''}`}>
                <div className="ep-out-head">{run.r.code === 0 ? 'ran' : `exit ${run.r.code ?? '?'}`} · {run.r.ms} ms{run.r.cwd ? ` · ${run.r.cwd}` : ''}{run.for !== text ? ' · edited since' : ''}</div>
                <pre>{run.r.out || '(no output)'}</pre>
              </div>))}
          </div>
        </div>
      </div>
    </div>
  )
}
