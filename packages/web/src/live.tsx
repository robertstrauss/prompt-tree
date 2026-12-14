import { AskCard } from './Perms.tsx'
import { useState } from 'react'
import { Md } from './md.tsx'
import { lastLine, liveStatus, liveText, toolVerb, type Live } from './livestate.ts'
export * from './livestate.ts'

/** The reply as it comes, in full: thinking (folded to its last line), steps, to-dos, text. */
export function LiveView({ l, done, compact }: { l: Live; done?: boolean; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const text = liveText(l), status = liveStatus(l)
  return (
    <div className={`live${compact ? ' compact' : ''}`}>
      {l.thinking && <div className={`live-think${open ? ' open' : ''}${l.thinkingNow ? ' now' : ''}`} onClick={() => setOpen(o => !o)} title={open ? 'Fold' : 'Show its thinking'}>
        <span className="lbl">{l.thinkingNow ? 'Thinking' : 'Thought'}</span>
        {open ? <div className="body"><Md text={l.thinking} agent /></div> : <span className="line">{lastLine(l.thinking)}</span>}
      </div>}
      {l.todos && !compact && <ul className="live-todos">{l.todos.map((t, i) => <li key={i} className={t.status}>
        <span className="box">{t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '◐' : ''}</span>
        {t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content}</li>)}</ul>}
      {l.steps.length > 0 && !compact && <div className="live-steps">{l.steps.filter(s => s.name !== 'TodoWrite').slice(-6).map((s, i, a) =>
        <div key={s.id ?? i} className={`step${s.done ? ' done' : i === a.length - 1 && !done ? ' now' : ''}${s.error ? ' err' : ''}`}>
          <span className="v">{toolVerb(s.name)}</span> <span className="a">{s.arg}</span></div>)}
        {l.steps.filter(s => s.name !== 'TodoWrite').length > 6 && <div className="step more">{l.steps.length - 6} earlier steps</div>}
      </div>}
      {text && <div className="msg assistant"><Md text={text} agent streaming={!done} /></div>}
      {!done && l.asks.map(a => <AskCard key={a.id} a={a} />)}
      {/* not done: always a line saying so, and what it is doing (until it ends) */}
      {!done && <div className="live-status working"><span className="typing"><span /><span /><span /></span>
        {l.queued ? 'Queued: starts when the turn running here ends' : l.asks.length ? 'Waiting for your answer' : l.thinkingNow ? 'Thinking' : status ?? (text ? 'Writing' : 'Working')}</div>}
    </div>
  )
}
