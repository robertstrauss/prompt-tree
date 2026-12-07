// The root folder, top center over the canvas: only chats whose working directory is inside it show.
// Its path in grey; a click opens a folder browser (subfolders holding chats come first, with counts).
import { useEffect, useRef, useState } from 'react'
import { getDirs, type Dirs } from './api.ts'
import { within } from './dirtree.ts'

export const tilde = (p: string, home: string) => (home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p)

export function RootPicker({ root, cwds, home, onPick }: { root: string; cwds: string[]; home: string; onPick: (root: string) => void }) {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<Dirs | null>(null)
  const [typed, setTyped] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const pane = useRef<HTMLDivElement>(null)
  const go = (path?: string) => getDirs(path).then(d => { setAt(d); setTyped(tilde(d.path, d.home)); setErr(null) }, e => setErr((e as Error).message))
  useEffect(() => { if (open) go(root || undefined) }, [open])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {                                  // a click elsewhere closes it
    if (!open) return
    const down = (e: PointerEvent) => { if (!pane.current?.contains(e.target as Node)) setOpen(false) }
    addEventListener('pointerdown', down, true)
    return () => removeEventListener('pointerdown', down, true)
  }, [open])
  const count = (dir: string) => cwds.filter(c => within(c, dir)).length
  const pick = (p: string) => { onPick(p); setOpen(false) }
  const sub = at ? at.dirs.map(n => ({ n, path: at.path === '/' ? `/${n}` : `${at.path}/${n}` })).map(d => ({ ...d, k: count(d.path) }))
    .sort((a, b) => +(b.k > 0) - +(a.k > 0)) : []
  return (
    <div className="rootpick" ref={pane} onPointerDown={e => e.stopPropagation()}>
      <button className="rootpath" title="Show only the chats that worked in a folder" onClick={() => setOpen(o => !o)}>
        {root ? tilde(root, home) : 'all chats'}
      </button>
      {open && (
        <div className="rootpane">
          <form onSubmit={e => { e.preventDefault(); go(typed) }}>
            <input value={typed} spellCheck={false} onChange={e => setTyped(e.target.value)} aria-label="Folder path" />
          </form>
          {err && <div className="rp-err">{err}</div>}
          <div className="rp-list">
            {at?.parent && <button className="rp-dir up" onClick={() => go(at.parent!)}>‹ {tilde(at.parent, at.home)}</button>}
            {sub.map(d => (
              <button key={d.n} className={`rp-dir${d.k ? '' : ' empty'}`} onClick={() => go(d.path)} onDoubleClick={() => pick(d.path)}>
                <span>{d.n}</span>{d.k > 0 && <span className="rp-n">{d.k}</span>}
              </button>
            ))}
            {at && !sub.length && <div className="rp-none">no subfolders</div>}
          </div>
          <div className="rp-bar">
            <button className="rp-all" onClick={() => pick('')} title="Every chat, coding or not">All chats</button>
            {at && <button className="rp-use" onClick={() => pick(at.path)}>Show {count(at.path)} chats in {at.path.split('/').filter(Boolean).at(-1) ?? '/'}</button>}
          </div>
        </div>
      )}
    </div>
  )
}
