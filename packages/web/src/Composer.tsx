// The prompt field, the same wherever it shows: at the end of a chat, or between turns to branch.
// A rich markdown editor (headings, typeset LaTeX editable as source), the agent and model to send to,
// and send (⌘↵). Sending somewhere other than the end of the chat starts a branch: the send button
// shows a branch then. At the end it goes on in line, whichever model it goes to (SPEC §15.ae). "+" adds more models: the prompt goes to each, one
// sibling branch per model, to compare their answers (SPEC §2.1). Besides agents, the field can be
// the editor (a note, sent to no one) or the shell (the default shell runs it in the chat's folder:
// black, monospace, a prompt and a block cursor); ⌥⌘A, ⌥⌘E and ⌥⌘T switch the focused field to the
// last agent, the editor and the shell. What is typed is a draft, saved as you type.
import { useEffect, useRef, useState } from 'react'
import type { EditorView } from '@codemirror/view'
import { createEditor } from './editor.ts'
import { drafts } from './drafts.ts'
import { UsageRings } from './UsageRings.tsx'
import { PermButtons } from './Perms.tsx'
import { cachedPrompt, effortFor, getAgents, setEffortFor, shellComplete, shellPrompt, type Agent } from './api.ts'
import { ShellPrompt } from './ansi.tsx'
import * as keys from './keys.ts'
import { readSettings } from './settings.ts'
import { syntaxHighlighting } from '@codemirror/language'
import { classHighlighter } from '@lezer/highlight'
import { langSupport } from './codelang.tsx'

export const EDITOR = 'editor', SHELL = 'shell', EDITOR_PLAIN = 'editor:plain'
export const isEditor = (m?: string) => m === EDITOR || m === EDITOR_PLAIN
const isMode = (m: string) => isEditor(m) || m === SHELL
let lastAgent = ''                                  // the agent ⌥⌘A goes back to
/** Something was just sent: the next prompt field at a chat's end takes the focus when it appears. */
const wantFocus = { at: 0 }
/** Commands run from any shell field, oldest first (↑ goes back through them after this chat's own). */
const HIST = 'pt.shellHistory'
const globalHistory = (): string[] => { try { return JSON.parse(localStorage.getItem(HIST) ?? '[]') } catch { return [] } }
const remember = (cmd: string) => localStorage.setItem(HIST, JSON.stringify([...globalHistory().filter(c => c !== cmd), cmd].slice(-300)))
const commonPrefix = (xs: string[]) => xs.reduce((a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i) })

let agentsP: Promise<Agent[]> | null = null
const agents = () => (agentsP ??= getAgents().catch(e => { agentsP = null; throw e }))

const ARROW = <svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
const BRANCH = <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
  <circle cx="4.5" cy="3.5" r="1.6" /><circle cx="4.5" cy="12.5" r="1.6" /><circle cx="11.5" cy="5.5" r="1.6" />
  <path d="M4.5 5.1v5.8M11.5 7.1c0 2.6-2.2 3.2-4.6 3.6-1.1.2-2 .7-2.4 1.3" /></svg>

/** Save (a floppy disk): what the editor's send does. */
export const SAVE = <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
  <path d="M2.5 2.5h9l2 2v9h-11z" /><path d="M5 2.5v3.5h5.5V2.5" /><rect x="4.5" y="9" width="7" height="4.5" /></svg>

export interface ComposerProps {
  draftKey: string            // the turn it follows
  defaultModel?: string       // what it sends to at first (the last one picked in this chat, or that turn's)
  agentModel?: string         // this chat's last agent: what Chat goes back to from the editor or the shell
  onPick?: (model: string) => void   // the user chose another kind or model
  atEnd: boolean              // after the chat's last turn (else sending branches)
  fresh?: boolean             // a new chat's first prompt: nothing above it, so nothing to branch from
  forceBranch?: boolean       // always sends as a new branch (a fork from the chat's end)
  dismissable?: boolean       // goes away when left empty
  autoFocus?: boolean
  single?: boolean            // no "send to several" (sticky notes)
  busy?: boolean
  /** In a script: the editor writes code in the file's language, put into the file where it is. */
  lang?: string
  /** The shell: where Tab completes (the turn it follows), and this chat's commands, oldest first. */
  at?: { tree: string; node: string }
  history?: string[]
  /** a new chat: the folder its shell starts in (for the prompt) */
  cwd?: string
  onSend: (text: string, models: string[], branch: boolean) => void
  onDismiss?: () => void
}

export function Composer({ cwd, draftKey, defaultModel, agentModel, onPick, atEnd, fresh, forceBranch, dismissable, autoFocus, single, busy, lang, at, history, onSend, onDismiss }: ComposerProps) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const saved = drafts.get(draftKey)
  const [text, setText] = useState(saved?.text ?? '')
  const [list, setList] = useState<Agent[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [model, setModelRaw] = useState(saved?.model || defaultModel || readSettings().defaultNew || 'claude-opus-5-5')
  const setModel = (m: string) => { if (!isMode(m)) lastAgent = m; setModelRaw(m) }
  const shell = model === SHELL
  // the shell's own prompt (its folder, its colours), as a terminal shows it
  const [prompt, setPrompt] = useState<string | null | undefined>(() => cachedPrompt(at, cwd))
  useEffect(() => {
    if (!shell) return
    let live = true
    setPrompt(cachedPrompt(at, cwd))
    shellPrompt(at, cwd).then(p => { if (live) setPrompt(p) }, () => {})
    return () => { live = false }
  }, [shell, at?.tree, at?.node, cwd])        // eslint-disable-line react-hooks/exhaustive-deps
  const [focused, setFocused] = useState(false)
  const [also, setAlso] = useState<string[]>([])           // send to several: the other models
  const [picking, setPicking] = useState(false)
  const S = useRef({ text, model, also }); S.current = { text, model, also }
  const branch = !fresh && (!!forceBranch || !atEnd || also.length > 0)
  const pick = (m: string) => { setModel(m); save(S.current.text, m); onPick?.(m) }
  const backTo = () => agentModel || lastAgent || (defaultModel && !isMode(defaultModel) ? defaultModel : readSettings().defaultNew) || 'claude-opus-5-5'
  const keep = useRef<{ anchor: number } | null>(null)      // (the field made anew for its next turn: the cursor stays)

  useEffect(() => { agents().then(setList, e => setError((e as Error).message)) }, [])

  const save = (t: string, m: string) => { if (t.trim()) drafts.save(draftKey, draftKey, t, m); else drafts.remove(draftKey) }
  const send = () => {
    const { text: t, model: m, also: more } = S.current
    if (!t.trim() || busyRef.current) return
    if (m === SHELL) remember(t.trim())
    if (atEndRef.current) wantFocus.at = Date.now()
    onSendRef.current(t, isMode(m) ? [m] : [m, ...more.filter(x => x !== m)], branchRef.current)
  }
  const busyRef = useRef(busy); busyRef.current = busy
  const atEndRef = useRef(atEnd); atEndRef.current = atEnd
  const histRef = useRef({ list: [] as string[], i: -1, draft: '' })
  const [comps, setComps] = useState<string[] | null>(null)
  const atRef = useRef(at); atRef.current = at
  const historyRef = useRef(history); historyRef.current = history
  const onSendRef = useRef(onSend); onSendRef.current = onSend
  const branchRef = useRef(branch); branchRef.current = branch
  const dismissRef = useRef({ dismissable, onDismiss }); dismissRef.current = { dismissable, onDismiss }
  // left empty, it goes on a click outside it (outside its sticky note, if in one); not when it only loses
  // the focus, so its own menus (the agent and model) can be used while it is empty
  const box = useRef<HTMLDivElement>(null)
  // the editor has no save button: a note is saved on a click anywhere outside it (or ⌘↵)
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const own = box.current
      if (!own || own.contains(e.target as Node) || !isEditor(S.current.model) || !S.current.text.trim()) return
      send()
    }
    addEventListener('pointerdown', down, true)
    return () => removeEventListener('pointerdown', down, true)
  }, [])
  useEffect(() => {
    if (!dismissable) return
    const down = (e: PointerEvent) => {
      const own = box.current?.closest('.sticky') ?? box.current
      if (!own || own.contains(e.target as Node) || S.current.text.trim()) return
      dismissRef.current.onDismiss?.()
    }
    addEventListener('pointerdown', down, true)
    return () => removeEventListener('pointerdown', down, true)
  }, [dismissable])

  useEffect(() => {
    const code = isEditor(model) && lang ? langSupport(lang) : null
    const setDoc = (v: EditorView, t: string) => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: t }, selection: { anchor: t.length } })
    const shellKeys = shell ? [
      { key: 'Tab', run: (v: EditorView) => {                  // complete the last word, as a terminal does
        const line = v.state.doc.sliceString(0, v.state.selection.main.head)
        shellComplete(atRef.current, line).then(({ word, items }) => {
          if (!items.length) { setComps([]); return }
          const pre = items.length === 1 ? items[0] + (items[0].endsWith('/') ? '' : ' ') : commonPrefix(items)
          if (pre.length > word.length) {
            const head = v.state.selection.main.head
            v.dispatch({ changes: { from: head - word.length, to: head, insert: pre }, selection: { anchor: head - word.length + pre.length } })
          }
          setComps(items.length > 1 ? items : null)
        }, () => {})
        return true
      } },
      { key: 'ArrowUp', run: (v: EditorView) => {             // the previous command (on the first line)
        if (v.state.doc.lineAt(v.state.selection.main.head).number !== 1) return false
        const h = histRef.current
        if (h.i < 0) { h.list = [...new Set([...globalHistory().filter(c => !(historyRef.current ?? []).includes(c)), ...(historyRef.current ?? [])])]; h.i = h.list.length; h.draft = v.state.doc.toString() }
        if (h.i === 0) return true
        h.i--; setDoc(v, h.list[h.i]); return true
      } },
      { key: 'ArrowDown', run: (v: EditorView) => {
        const h = histRef.current
        if (h.i < 0 || v.state.doc.lineAt(v.state.selection.main.head).number !== v.state.doc.lines) return false
        h.i++
        if (h.i >= h.list.length) { setDoc(v, h.draft); h.i = -1 } else setDoc(v, h.list[h.i])
        return true
      } },
    ] : []
    const v = createEditor(host.current!, {
      doc: text,
      placeholder: shell ? 'a command  (↵ to run · Tab completes · ↑ the last one)' : code ? `code, put into the file here  (⌘↵ to save)`
        : model === EDITOR_PLAIN ? 'A note, as plain text…  (⌘↵ to save)' : isEditor(model) ? 'A note…  (markdown and LaTeX · ⌘↵ to save)'
        : atEnd ? 'Message…  (markdown and LaTeX · ⌘↵ to send)' : 'Branch from here…  (⌘↵ to send)',
      plain: shell || model === EDITOR_PLAIN, terminal: shell,
      code: code ? [code, syntaxHighlighting(classHighlighter)] : undefined,
      keys: shellKeys,
      onChange: t => { setText(t); save(t, S.current.model); setComps(null) },
      onSubmit: send,
      onFocus: () => setFocused(true),
      onBlur: () => { setFocused(false); drafts.settle() },
    })
    view.current = v
    const focusNow = autoFocus || (atEnd && Date.now() - wantFocus.at < 60_000)
    if (focusNow) {
      if (!autoFocus) wantFocus.at = 0
      requestAnimationFrame(() => v.contentDOM.focus({ preventScroll: true }))   // (focus alone would scroll to it, maybe before it is placed)
    }
    if (keep.current) { v.dispatch({ selection: { anchor: Math.min(keep.current.anchor, v.state.doc.length) } }); v.contentDOM.focus({ preventScroll: true }); keep.current = null }
    return () => { keep.current = v.hasFocus ? { anchor: v.state.selection.main.head } : null; v.destroy() }
  }, [draftKey, shell, model === EDITOR_PLAIN, isEditor(model), lang])          // eslint-disable-line react-hooks/exhaustive-deps
  // ⌥⌘A / ⌥⌘E / ⌥⌘T (rebindable): this field (if it has the focus) to the last agent, the editor, the
  // shell; ⌘. to the next of the three
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!host.current?.contains(document.activeElement)) return
      const agent = backTo()
      const kind = shell ? 2 : isEditor(model) ? 1 : 0
      const to = keys.is(e, 'toEditor') ? EDITOR : keys.is(e, 'toShell') ? SHELL : keys.is(e, 'toAgent') ? agent
        : keys.is(e, 'nextKind') ? [EDITOR, SHELL, agent][kind] : null
      if (!to || isMode(to) && to === model) return
      e.preventDefault(); e.stopPropagation()
      pick(to)
      requestAnimationFrame(() => view.current?.focus())
    }
    addEventListener('keydown', k, true)
    return () => removeEventListener('keydown', k, true)
  })
  useEffect(() => { if (focused) view.current?.focus() }, [shell, isEditor(model)])   // eslint-disable-line react-hooks/exhaustive-deps

  const models = list?.flatMap(a => a.models.map(m => ({ ...m, agent: a.name }))) ?? []
  const [effort, setEffort] = useState(() => effortFor(model))
  useEffect(() => { setEffort(effortFor(model)) }, [model])
  // a model not offered now (this chat's, or a saved draft's): under its agent, by its id's prefix
  const agentOf = (id: string) => list?.find(a => a.id !== 'claude-code' && id.startsWith(a.id + '/'))?.name ?? 'Claude Code'
  const extra = (id: string) => ({ id, label: id.replace(/^claude-/, '').replace(/^[\w-]+\//, ''), agent: agentOf(id) })
  if (defaultModel && !models.some(m => m.id === defaultModel)) models.unshift(extra(defaultModel))
  if (!isMode(model) && !models.some(m => m.id === model)) models.push(extra(model))
  const chosen = isMode(model) ? undefined : list?.find(a => a.name === agentOf(model))
  const label = (id: string) => models.find(m => m.id === id)?.label ?? id.replace(/^claude-/, '')
  useEffect(() => {
    if (!picking) return
    const close = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest?.('.several')) setPicking(false) }
    addEventListener('pointerdown', close, true)
    return () => removeEventListener('pointerdown', close, true)
  }, [picking])
  const unavailable = !!list && !!chosen && !chosen.available

  return (
    <div ref={box} className={`composer${shell ? ' shell' : isEditor(model) ? ' editor' : ''}${focused ? ' focused' : ''}${text.trim() ? ' has-text' : ''}${branch ? ' branching' : ''}`}
      onClick={e => { e.stopPropagation(); if (!(e.target as HTMLElement).closest('select, button')) view.current?.focus() }}>
      {shell ? <div className="sh-row"><ShellPrompt text={prompt} /><div ref={host} className="composer-field" /></div> : <div ref={host} className="composer-field" />}
      {shell && comps && <div className="sh-comps">{comps.length ? comps.slice(0, 60).map(c => <span key={c}>{c.replace(/\/$/, '').split('/').pop()}{c.endsWith('/') ? '/' : ''}</span>) : <span className="none">no completions</span>}</div>}
      <div className="composer-bar">
        {/* what it is (a chat with a model, a note in the editor, a command), then which: the model, the
            note's format, the shell (later: a notebook's kernel) */}
        <select className="kind" value={shell ? 'shell' : isEditor(model) ? 'editor' : 'chat'} title="Chat with a model, write in the editor, or run a command"
          onChange={e => {
            const k = e.target.value
            const to = k === 'editor' ? EDITOR : k === 'shell' ? SHELL
              : backTo()
            pick(to)
          }}>
          <option value="chat" title={`Send it to a model (${keys.pretty(keys.keyOf('toAgent'))})`}>Chat</option>
          <option value="editor" title={`${lang ? 'Code put into the file' : 'Save it as a note, sent to no one'} (${keys.pretty(keys.keyOf('toEditor'))})`}>{lang ? 'Code' : 'Editor'}</option>
          <option value="shell" title={`Run it in the chat's folder (${keys.pretty(keys.keyOf('toShell'))})`}>Shell</option>
        </select>
        <select value={model} title={shell ? 'The shell it runs in' : isEditor(model) ? 'What the note is written as' : 'The model to send to'}
          onChange={e => pick(e.target.value)}>
          {shell ? <option value={SHELL}>Default shell</option>
            : isEditor(model) && lang ? <option value={EDITOR}>{lang}</option>
            : isEditor(model) ? <>
              <option value={EDITOR}>Markdown</option>
              <option value={EDITOR_PLAIN}>Plain text</option>
            </>
            : <>
              {list?.filter(a => a.available || a.name === agentOf(model) || a.id === 'claude-code').map(a => (
                <optgroup key={a.id} label={a.available ? a.name : `${a.name}: ${a.id === "claude-code" ? "not installed" : a.hint ?? "not running"}`}>
                  {models.filter(m => m.agent === a.name).map(m => <option key={m.id} value={m.id}>{m.label}{m.id === (agentModel ?? defaultModel) ? ' · this chat' : ''}</option>)}
                </optgroup>
              ))}
              {!list && <option value={model}>{model.replace(/^claude-/, '')}</option>}
            </>}
        </select>
        {/* how hard it thinks: the levels this model takes (its default unless one is chosen; kept per model) */}
        {!isMode(model) && (() => {
          const m = models.find(x => x.id === model)
          if (!m?.efforts?.length) return null
          return <select className="effort" value={effort} title="Effort: how long it thinks before answering"
            onChange={e => { setEffortFor(model, e.target.value); setEffort(e.target.value) }}>
            <option value="" title="its default">{m.effort ?? 'default effort'}</option>
            {m.efforts.filter(x => x !== m.effort).map(x => <option key={x} value={x}>{x}</option>)}
          </select>
        })()}
        {!single && !isMode(model) && <span className="several">
          {also.map(m => <span key={m} className="also" title="also sent to this model, as its own branch">+ {label(m)}
            <button title="Don't send to this one" onClick={() => setAlso(a => a.filter(x => x !== m))}>×</button></span>)}
          <button className="add-model" title="Send to several models: one branch each, to compare" onClick={() => setPicking(p => !p)}>+</button>
          {picking && <div className="several-menu">
            <div className="several-head">Also send to</div>
            {list?.filter(a => a.available).map(a => <div key={a.id} className="several-group"><div className="several-agent">{a.name}</div>
              {models.filter(m => m.agent === a.name && m.id !== model).map(m => <label key={m.id}>
                <input type="checkbox" checked={also.includes(m.id)} onChange={e => setAlso(x => e.target.checked ? [...x, m.id] : x.filter(y => y !== m.id))} />{m.label}</label>)}
            </div>)}
          </div>}
        </span>}
        {error && <span className="composer-err">{error}</span>}
        {unavailable && <span className="composer-err">{chosen!.id === 'claude-code' ? 'claude not found' : chosen!.hint === 'no API key' ? `${chosen!.name}: no API key` : `${chosen!.name} isn't available`}</span>}
        <span className="composer-hint">{shell ? 'runs in this chat\'s shell' : isEditor(model) && lang ? 'saved into the file when you click away (⌘↵)' : isEditor(model) ? 'saved when you click away (⌘↵) · sends nothing' : also.length ? `sends to ${also.length + 1} models, a branch each` : branch ? (atEnd ? 'sends as a fork' : 'sends as a new branch from here') : ''}</span>
        {/* what it may do, then this chat's context and the agent's usage (hover for the numbers) */}
        {!isMode(model) && <PermButtons model={model} at={at} />}
        {!isMode(model) && at && <UsageRings tree={at.tree} node={at.node} contextWindow={models.find(x => x.id === model)?.context} />}
        {!isEditor(model) && <button className="send" disabled={!text.trim() || busy || !!unavailable} onClick={send}
          title={shell ? 'Run (⌘↵)' : branch ? 'Branch: send with only the context above (⌘↵)' : 'Send (⌘↵)'}>{shell ? '↵' : branch ? BRANCH : ARROW}</button>}
      </div>
    </div>
  )
}
