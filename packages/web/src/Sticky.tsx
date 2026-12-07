// Sticky notes (SPEC §3.1): a quick side question about a passage, asked beside the chat. Sending makes
// a branch from that turn whose prompt quotes the passage; the first question and answer show in the
// note. × takes it from beside the chat for good (the branch stays in the tree); ⤢ opens the branch.
import { useEffect, useState } from 'react'
import { Composer } from './Composer.tsx'
import { getTurn, runEvents, sendPrompt, type Turn } from './api.ts'
import { stickyPrompt, stickyQuestion } from '../../core/src/turns.ts'
import { Md } from './md.tsx'

/** Notes asked but not yet sent: their quote and turn, kept with the draft of the question. */
const KEY = 'pt.stickies'
export const stickyQuotes = {
  all: (): Record<string, { turn: string; quote: string }> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { return {} } },
  set(key: string, v: { turn: string; quote: string }) { localStorage.setItem(KEY, JSON.stringify({ ...this.all(), [key]: v })) },
  remove(key: string) { const a = this.all(); delete a[key]; localStorage.setItem(KEY, JSON.stringify(a)) },
}

/** Where a passage is in a bubble (the top of its first line, in page coordinates); the bubble's top if
 *  it can't be found (the text was reflowed by markdown, say). */
export function anchorY(bubble: HTMLElement, quote: string): number {
  const want = quote.replace(/\s+/g, ' ').trim().slice(0, 40)
  if (want) {
    const w = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT)
    const parts: { n: Text; at: number }[] = []
    let all = ''
    for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) { parts.push({ n, at: all.length }); all += n.data.replace(/\s+/g, ' ') }
    const i = all.indexOf(want)
    if (i >= 0) {
      const p = parts.findLast(x => x.at <= i)!
      const r = document.createRange()
      r.setStart(p.n, Math.min(p.n.length, i - p.at)); r.setEnd(p.n, Math.min(p.n.length, i - p.at + 1))
      const rect = r.getBoundingClientRect()
      if (rect.height) return rect.top
    }
  }
  return bubble.getBoundingClientRect().top
}

interface Props {
  id: string; index: number; quote: string; style: React.CSSProperties
  defaultModel?: string
  send?: { tree: string; node: string }   // a new note: where its branch starts
  made?: Turn                             // a note already sent: its branch's first turn
  onClose: () => void
  onMade?: (turn: string) => Promise<void>
  onExpand?: () => void
}

export function StickyNote({ id, index, quote, style, defaultModel, send, made, onClose, onMade, onExpand }: Props) {
  const [run, setRun] = useState<{ q: string; out: string; error?: string; done?: boolean } | null>(null)
  const [qa, setQa] = useState<{ q: string; a: string } | null>(null)
  useEffect(() => {                                  // a kept note: its first question and answer
    if (!made) return
    getTurn(made.tree, made.first, made.last).then(ns => {
      const text = (n: (typeof ns)[number]) => n.content.filter(b => b.t === 'text').map(b => (b as { md: string }).md).join('\n\n')
      const q = stickyQuestion(text(ns[0]))
      const a = ns.slice(1).filter(n => n.role === 'assistant').map(text).filter(Boolean).join('\n\n')
      setQa({ q, a })
    }, () => setQa({ q: made.title, a: made.preview }))
  }, [made?.id, made?.last])                         // eslint-disable-line react-hooks/exhaustive-deps

  const ask = async (text: string, model: string) => {
    if (!send) return
    setRun({ q: text, out: '' })
    try {
      const r = await sendPrompt({ tree: send.tree, node: send.node, text: stickyPrompt(quote, text), model, branch: true })
      runEvents(r, e => {
        if (e.type === 'pt_text') setRun(p => p && { ...p, out: e.text })
        else if (e.type === 'assistant') {
          const t = (e.message?.content ?? []).filter((x: any) => x.type === 'text').map((x: any) => x.text).join('\n\n')
          if (t) setRun(p => p && { ...p, out: p.out ? `${p.out}\n\n${t}` : t })
        } else if (e.type === 'pt_done') {
          setRun(p => p && { ...p, done: true, error: e.error })
          if (e.turn && !e.error) onMade?.(e.turn).catch(err => setRun(p => p && { ...p, error: (err as Error).message }))
        }
      })
    } catch (e) { setRun(p => p && { ...p, error: (e as Error).message, done: true }) }
  }

  const q = qa?.q ?? run?.q, a = qa?.a ?? run?.out
  return (
    <div className={`sticky${made ? ' made' : ''}`} data-id={id} data-index={index} data-quote={quote} style={style}>
      <div className="sticky-head">
        <span className="sticky-glyph">🗒</span>
        <blockquote title={quote}>{quote}</blockquote>
        {onExpand && <button title="Open this branch as a chat" onClick={onExpand}>⤢</button>}
        <button title={made ? 'Remove from beside the chat (the branch stays in the tree)' : 'Discard'} onClick={onClose}>×</button>
      </div>
      {q !== undefined
        ? <div className="sticky-body">
            <div className="sticky-q"><Md text={q} /></div>
            {a ? <div className="sticky-a"><Md text={a} /></div>
              : run?.error ? null : <div className="typing"><span /><span /><span /></div>}
            {run?.error && <div className="err">{run.error}</div>}
          </div>
        : <Composer draftKey={id} defaultModel={defaultModel} atEnd={false} dismissable autoFocus
            single onSend={(t, m) => ask(t, m[0])} onDismiss={onClose} />}
    </div>
  )
}
