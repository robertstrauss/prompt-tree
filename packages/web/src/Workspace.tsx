// Work and Explore. Explore: everything under the workspace folder on the canvas (the chats, the
// documents, or both: the filter in the search box). Work: a blank canvas, and only what you open from
// the file list; what is open (and its order) is kept in the workspace's .prompt-tree/ (SPEC §15).
import { useEffect, useRef, useState } from 'react'

export type Mode = 'work' | 'explore'
export type Kind = 'chats' | 'pdf' | 'md' | 'code'
export const KIND_LABEL: Record<Kind, string> = { chats: 'Chats', pdf: 'PDFs', md: 'Markdown notes', code: 'Code & text files' }

/** The switch: one label shows, the knob covers the other; a click (or ←/→) slides it over. */
export function ModeSwitch({ mode, set, big }: { mode: Mode; set: (m: Mode) => void; big?: boolean }) {
  return (
    <button className={`mswitch ${mode}${big ? ' big' : ''}`} role="switch" aria-checked={mode === 'work'}
      title={mode === 'work' ? 'Work: a blank canvas with what you open from the file list (click for Explore)' : 'Explore: everything in the workspace (click for Work)'}
      onClick={() => set(mode === 'work' ? 'explore' : 'work')}
      onKeyDown={e => { if (e.key === 'ArrowLeft') set('work'); if (e.key === 'ArrowRight') set('explore') }}>
      <span className="ms-l">Work</span><span className="ms-r">Explore</span><span className="ms-knob" />
    </button>
  )
}

/** Explore's filter: which kinds of things the canvas shows. */
export function KindFilter({ kinds, set }: { kinds: Set<Kind>; set: (k: Set<Kind>) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const d = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    addEventListener('pointerdown', d, true)
    return () => removeEventListener('pointerdown', d, true)
  }, [open])
  const all = Object.keys(KIND_LABEL) as Kind[]
  const label = kinds.size === all.length ? 'All' : [...kinds].map(k => KIND_LABEL[k].split(' ')[0]).join(' + ') || 'Nothing'
  return (
    <span className="kfilter" ref={box}>
      <button className={`kf-btn${kinds.size < all.length ? ' on' : ''}`} title="What the canvas shows" onClick={() => setOpen(o => !o)}>
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M2 3h12l-4.6 5.4V13l-2.8-1.4V8.4z" /></svg>
        <span>{label}</span>
      </button>
      {open && <span className="kf-pop">
        {all.map(k => <label key={k}><input type="checkbox" checked={kinds.has(k)} onChange={e => {
          const n = new Set(kinds); if (e.target.checked) n.add(k); else n.delete(k); set(n)
        }} />{KIND_LABEL[k]}</label>)}
      </span>}
    </span>
  )
}

/** The canvas with nothing open (Work): one hint, fixed in the middle. */
export const EmptyHint = () => <div className="empty-hint">Open a document or chat to start</div>
