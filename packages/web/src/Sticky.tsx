// Sticky notes (SPEC §3.1): a passage selected, then "ask" (a side question to an agent, which gets
// the passage: "N lines selected") or "note" (an annotation, in the markdown editor, sent to no one).
// Either makes a branch from that turn whose prompt quotes the passage; the question and answer, or
// the note, show beside it, and the passage stays highlighted (yellow: asked; green: noted). × takes
// it from beside the chat for good (the branch stays in the tree); ⤢ opens the branch.
import { useEffect, useState } from 'react'
import { Composer, EDITOR } from './Composer.tsx'
import { getTurn, rewriteNode, runEvents, sendPrompt, setSticky, type PathNode, type Turn } from './api.ts'
import { drafts } from './drafts.ts'
import { stickyPrompt, stickyQuestion } from '../../core/src/turns.ts'
import { Md } from './md.tsx'

export type NoteKind = 'ask' | 'note'

/** Notes asked but not yet sent: their quote and turn, kept with the draft of the question. */
const KEY = 'pt.stickies'
export const stickyQuotes = {
  all: (): Record<string, { turn: string; quote: string; kind?: NoteKind }> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { return {} } },
  set(key: string, v: { turn: string; quote: string; kind?: NoteKind }) { localStorage.setItem(KEY, JSON.stringify({ ...this.all(), [key]: v })) },
  remove(key: string) { const a = this.all(); delete a[key]; localStorage.setItem(KEY, JSON.stringify(a)) },
}

/** The DOM range of a passage in an element, matched with whitespace collapsed (a selection's text and
 *  the DOM's differ in spacing); if the whole passage isn't found (math, say), its first 40 characters. */
export function rangeOf(root: HTMLElement, quote: string): Range | null {
  // a turn's bubble: its reply first (the prompt above it may quote the same words)
  if (root.classList.contains('bubble')) {
    for (const part of [...root.querySelectorAll<HTMLElement>(':scope > .bpart:not(.prompt)'), root]) {
      const r = rangeIn(part, quote)
      if (r) return r
    }
    return null
  }
  return rangeIn(root, quote)
}

function rangeIn(root: HTMLElement, quote: string): Range | null {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n => ((n.parentElement?.closest('.katex-mathml, .src-bar, .msg-edit, button') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)),
  })
  // whitespace is left out on both sides: a selection's line breaks need not be in the text (a PDF's
  // text layer puts each line in its own span, markdown reflows)
  let all = ''
  const at: { n: Text; o: number }[] = []          // for each character of `all`: where it is
  for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
    for (let i = 0; i < n.data.length; i++) {
      if (/\s/.test(n.data[i])) continue
      all += n.data[i]
      at.push({ n, o: i })
    }
  }
  // the whole passage; else its start; else (a selection across math holds the formula's source too)
  // the first piece of it that is in the text
  const q = quote.replace(/\s+/g, '')
  const pieces = [q, q.slice(0, 40), q.slice(0, 16)]
  for (let i = 0; i + 12 <= q.length && pieces.length < 60; i += 6) pieces.push(q.slice(i, i + 12))
  for (const want of pieces) {
    if (!want) continue
    const i = all.indexOf(want)
    if (i < 0) continue
    const a = at[i], z = at[i + want.length - 1]
    const r = document.createRange()
    r.setStart(a.n, a.o); r.setEnd(z.n, z.o + 1)
    return r
  }
  return null
}

/** Where a passage is in a bubble (the top of its first line, in page coordinates); the bubble's top if
 *  it can't be found (the text was reflowed by markdown, say). */
export function anchorY(bubble: HTMLElement, quote: string): number {
  const r = rangeOf(bubble, quote)
  const rect = r?.getClientRects()[0]
  return rect?.height ? rect.top : bubble.getBoundingClientRect().top
}

/** Highlight passages for good (CSS custom highlights: no change to the DOM), by kind. */
export function highlight(parts: { el: HTMLElement; quote: string; kind: NoteKind; id?: string }[]): Map<string, Range> {
  const out = new Map<string, Range>()
  const H = (globalThis as any).Highlight, reg = (CSS as any).highlights
  if (!H || !reg) return out
  const by: Record<NoteKind, Range[]> = { ask: [], note: [] }
  for (const p of parts) { const r = rangeOf(p.el, p.quote); if (r) { by[p.kind].push(r); if (p.id) out.set(p.id, r) } }
  reg.set('pt-ask', new H(...by.ask))
  reg.set('pt-note', new H(...by.note))
  return out
}

/** "N lines selected": what an agent asked about a passage will receive with the question. */
export function SelectionChip({ quote }: { quote: string }) {
  const n = quote.split('\n').filter(l => l.trim()).length
  return <span className="sel-chip" title={quote.slice(0, 1200)}>{n} line{n === 1 ? '' : 's'} selected</span>
}

interface Props {
  id: string; index: number; quote: string; style: React.CSSProperties
  kind?: NoteKind
  defaultModel?: string
  send?: { tree: string; node: string }   // a new note: where its branch starts
  made?: Turn                             // a note already sent: its branch's first turn
  onClose: () => void
  onMade?: (turn: string) => Promise<void>
  onExpand?: () => void
  /** open its branch in the other half of the screen */
  onSplit?: () => void
  /** a kept note was rewritten, or its question asked again */
  onEdited?: () => Promise<void>
}

export function StickyNote({ id, index, quote, style, kind = 'ask', defaultModel, send, made, onClose, onMade, onExpand, onSplit, onEdited }: Props) {
  const [run, setRun] = useState<{ q: string; out: string; error?: string; done?: boolean; status?: string } | null>(null)
  const [qa, setQa] = useState<{ q: string; a: string } | null>(null)
  // a kept note's prompt node, and how it can be edited: a note is rewritten in place; a question to a
  // model run from here (a local model, an API) is asked again as a new branch; Claude Code's are not edited
  const [prompt, setPrompt] = useState<{ node: PathNode; model?: string } | null>(null)
  const [editing, setEditing] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {                                  // a kept note: its first question and answer
    if (!made) return
    getTurn(made.tree, made.first, made.last).then(ns => {
      const text = (n: (typeof ns)[number]) => n.content.filter(b => b.t === 'text').map(b => (b as { md: string }).md).join('\n\n')
      const q = stickyQuestion(text(ns[0]))
      const a = ns.slice(1).filter(n => n.role === 'assistant').map(text).filter(Boolean).join('\n\n')
      setQa({ q, a })
      const reply = ns.find(n => n.role === 'assistant' && n.actor?.model)
      if (ns[0].actor?.agent === 'editor' || (ns[0].source?.adapter === 'prompt-tree' && reply?.source?.adapter === 'prompt-tree'))
        setPrompt({ node: ns[0], model: ns[0].actor?.agent === 'editor' ? undefined : reply?.actor?.model })
    }, () => setQa({ q: made.title, a: made.preview }))
  }, [made?.id, made?.last, made?.title])                         // eslint-disable-line react-hooks/exhaustive-deps

  const ask = async (text: string, model: string) => {
    if (!send) return
    setRun({ q: text, out: '' })
    try {
      const r = await sendPrompt({ tree: send.tree, node: send.node, text: stickyPrompt(quote, text), model, branch: true })
      runEvents(r, e => {
        if (e.type === 'pt_text') setRun(p => p && { ...p, out: e.text, status: undefined })
        else if (e.type === 'pt_thinking') setRun(p => p && { ...p, status: lastLine(e.text) })
        else if (e.type === 'assistant') {                 // Claude Code: its text, else what it is doing
          const c: any[] = e.message?.content ?? []
          const t = c.filter(x => x.type === 'text').map(x => x.text).join('\n\n')
          const th = c.filter(x => x.type === 'thinking').map(x => x.thinking).join('\n')
          const tool = c.find(x => x.type === 'tool_use')
          setRun(p => p && { ...p, out: t ? (p.out ? `${p.out}\n\n${t}` : t) : p.out,
            status: tool ? `${toolVerb(tool.name)}${toolArg(tool.input)}` : th ? lastLine(th) : t ? undefined : p.status })
        } else if (e.type === 'pt_done') {
          setRun(p => p && { ...p, done: true, error: e.error })
          if (e.turn && !e.error) onMade?.(e.turn).catch(err => setRun(p => p && { ...p, error: (err as Error).message }))
        }
      })
    } catch (e) { setRun(p => p && { ...p, error: (e as Error).message, done: true }) }
  }

  const editKey = `edit:${id}`
  const startEdit = () => { drafts.save(editKey, editKey, qa?.q ?? '', prompt?.model ?? EDITOR); setErr(null); setEditing(true) }
  const saveEdit = async (text: string, model: string) => {
    if (!prompt) return
    const n = prompt.node
    try {
      if (!prompt.model && model === EDITOR) await rewriteNode({ tree: n.tree, node: n.id, to: stickyPrompt(quote, text) })
      else {                                         // asked again: a new branch beside the old, which leaves the chat's side
        const r = await sendPrompt({ tree: n.tree, node: n.parents[0], text: stickyPrompt(quote, text), model, branch: true })
        await new Promise<void>((ok, bad) => runEvents(r, e => {
          if (e.type !== 'pt_done') return
          if (e.error || !e.turn) return bad(new Error(e.error ?? 'no reply'))
          Promise.all([setSticky(e.turn, { quote, kind }), setSticky(made!.id, { dismissed: true })]).then(() => ok(), bad)
        }))
      }
      drafts.remove(editKey); setEditing(false)
      await onEdited?.()
    } catch (x) { setErr((x as Error).message) }
  }

  const q = qa?.q ?? run?.q, a = qa?.a ?? run?.out
  // a kept one: a click opens its branch beside (in split view, the original stays on the left)
  const open = made && onSplit && !editing ? (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, a, input, textarea, .cm-editor') || getSelection()?.toString()) return
    onSplit()
  } : undefined
  return (
    <div className={`sticky ${kind}${made ? ' made' : ''}${open ? ' opens' : ''}`} onClick={open} title={open ? 'Open beside' : undefined} data-id={id} data-index={index} data-quote={quote} style={style}>
      <div className="sticky-head">
        <span className="sticky-glyph">{kind === 'note' ? '✎' : '🗒'}</span>
        <blockquote title={quote}>{quote}</blockquote>
        {prompt && !editing && <button title={prompt.model ? 'Edit the question: it is asked again, as a new branch' : 'Edit this note'} onClick={startEdit}>✎</button>}
        {onSplit && <button title="Open beside: in the other half of the screen" onClick={onSplit}>◫</button>}
        {onExpand && <button title="Open this branch as a chat" onClick={onExpand}>⤢</button>}
        <button title={made ? 'Remove from beside the chat (the branch stays in the tree)' : 'Discard'} onClick={onClose}>×</button>
      </div>
      {editing
        ? <>
            <Composer draftKey={editKey} defaultModel={prompt?.model ?? EDITOR} atEnd single autoFocus onSend={(t, m) => saveEdit(t, m[0])}
              dismissable onDismiss={() => setEditing(false)} />
            {err && <div className="err">{err}</div>}
          </>
        : q !== undefined
        ? <div className="sticky-body">
            <div className="sticky-q"><Md text={q} /></div>
            {a && <div className="sticky-a"><Md text={a} /></div>}
            {kind !== 'note' && !run?.error && (run ? !run.done : !a) && <div className="thinking-now">
              <div className="typing" title="thinking"><span /><span /><span /></div>
              {run?.status && <span className="status">{run.status}</span>}
            </div>}
            {run?.error && <div className="err">{run.error}</div>}
          </div>
        : <>
            {kind === 'ask' && <SelectionChip quote={quote} />}
            <Composer draftKey={id} defaultModel={kind === 'note' ? EDITOR : defaultModel} atEnd={false} dismissable autoFocus
              single onSend={(t, m) => ask(t, m[0])} onDismiss={onClose} />
          </>}
    </div>
  )
}

const lastLine = (t: string) => t.trim().split('\n').filter(Boolean).at(-1)?.replace(/^[#*\s]+|\*+$/g, '').slice(0, 90) ?? ''
const toolVerb = (n: string) => ({ Read: 'Reading', Grep: 'Searching', Glob: 'Looking for files', Bash: 'Running', WebSearch: 'Searching the web', WebFetch: 'Reading a page', Edit: 'Editing', Write: 'Writing' } as Record<string, string>)[n] ?? `Using ${n}`
const toolArg = (i: any) => { const v = i?.file_path ?? i?.pattern ?? i?.query ?? i?.url ?? i?.description; return v ? ` ${String(v).split('/').at(-1)!.slice(0, 50)}` : '' }
