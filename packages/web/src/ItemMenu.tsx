// The ⋯ menu on each row of the list (SPEC §15): rename, fork, open in, archive (chats), delete. A
// deleted row turns into a banner with Undo for 5 s (⌘Z/Ctrl-Z too); only then is it moved to the Trash.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { itemOp, setForkName, setTitle, type ItemTarget } from './api.ts'

export interface RowItem {
  key: string                 // unique in the list
  label: string               // its name, as shown
  target: ItemTarget
  chat?: { adapter?: string; archived?: boolean }   // a chat (else a file)
  /** a fork (a branch of the chat `target` names, from this turn): renamed and deleted on its own;
   *  the chat's archive is not offered on it */
  fork?: string
  forks?: number              // a chat: how many forks go with it when it is deleted
}

interface Ctx {
  pending: { key: string; label: string } | null
  renaming: string | null
  setRenaming: (k: string | null) => void
  del: (it: RowItem) => void
  undo: () => void
  rename: (it: RowItem, name: string) => Promise<void>
  fork: (it: RowItem) => void
  archive: (it: RowItem) => void
  open: (it: RowItem, how: 'finder' | 'agent' | 'default') => void
  error: string | null
}
const C = createContext<Ctx | null>(null)

/** Holds the delete that is waiting, and does each action; `onChanged` refreshes what the list shows. */
export function ItemActions({ children, onChanged, onFork }: { children: ReactNode; onChanged: () => void; onFork: (group: string) => void }) {
  const [pending, setPending] = useState<{ key: string; label: string } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef(0), commit = useRef<(() => void) | null>(null)
  const fail = (e: unknown) => { setError((e as Error).message); setTimeout(() => setError(null), 6000) }
  const done = (p: Promise<unknown>) => p.then(onChanged, fail)
  const flush = () => { clearTimeout(timer.current); const c = commit.current; commit.current = null; c?.() }
  const undo = () => { clearTimeout(timer.current); commit.current = null; setPending(null) }
  const del = (it: RowItem) => {
    flush()                                              // an earlier one waiting: it goes now
    setPending({ key: it.key, label: it.label })
    commit.current = () => { setPending(null); done(itemOp(it.target, 'trash', it.fork ? { fork: it.fork } : {})) }
    timer.current = window.setTimeout(flush, 5000)
  }
  useEffect(() => {
    if (!pending) return
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopPropagation(); undo() }
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [pending])
  useEffect(() => () => flush(), [])                     // leaving the list: a waiting delete goes ahead
  const ctx: Ctx = {
    pending, renaming, setRenaming, del, undo, error,
    rename: async (it, name) => {
      setRenaming(null)
      if (!name.trim() || name.trim() === it.label) return
      await done(it.fork ? setForkName(it.fork, name.trim())
        : 'tree' in it.target && it.chat ? setTitle(it.target.tree, name.trim()) : itemOp(it.target, 'rename', { name: name.trim() }))
    },
    fork: it => { if (it.chat && 'tree' in it.target) onFork(it.target.tree); else done(itemOp(it.target, 'duplicate')) },
    archive: it => done(itemOp(it.target, 'archive', { on: !it.chat?.archived })),
    open: (it, how) => { itemOp(it.target, 'open', { how }).catch(fail) },
  }
  return <C.Provider value={ctx}>{children}{error && <div className="item-err" onClick={() => setError(null)}>{error}</div>}</C.Provider>
}

/** A row of the list with its ⋯ menu: the banner while it is being deleted, a field while renamed. */
export function ItemRow({ it, children }: { it: RowItem; children: ReactNode }) {
  const a = useContext(C)!
  const [menu, setMenu] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const off = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setMenu(false) }
    window.addEventListener('mousedown', off)
    return () => window.removeEventListener('mousedown', off)
  }, [menu])
  if (a.pending?.key === it.key) {
    return <div className="lrow deleted">Deleted {it.label}. <button onClick={a.undo} title="Undo (⌘Z)">Undo</button></div>
  }
  if (a.renaming === it.key) {
    return <div className="lrow renaming"><input defaultValue={it.label} spellCheck={false}
      ref={el => { if (el && !el.dataset.on) { el.dataset.on = '1'; el.focus(); const dot = it.chat ? -1 : it.label.lastIndexOf('.'); el.setSelectionRange(0, dot > 0 ? dot : it.label.length) } }}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') a.rename(it, e.currentTarget.value); if (e.key === 'Escape') a.setRenaming(null) }}
      onBlur={e => a.rename(it, e.currentTarget.value)} /></div>
  }
  const agent = it.chat?.adapter === 'claude-code' ? 'Claude Code' : it.chat?.adapter === 'codex' ? 'Codex' : null
  const pick = (f: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); setMenu(false); f() }
  return (
    <div className={`lrow-wrap${menu ? ' menu-on' : ''}`} ref={box}>
      {children}
      <button className="lmore" title="More" onClick={e => { e.stopPropagation(); setMenu(m => !m) }}>⋯</button>
      {menu && <div className="lmenu" onClick={e => e.stopPropagation()}>
        <button onClick={pick(() => a.setRenaming(it.key))}>Rename</button>
        <button onClick={pick(() => a.fork(it))} title={it.chat ? 'Open it with the prompt set to start a new branch: the first send makes a separate chat' : 'A copy beside it'}>Fork</button>
        <div className="lsub">Open in</div>
        <button onClick={pick(() => a.open(it, 'finder'))}>Finder</button>
        {agent && <button onClick={pick(() => a.open(it, 'agent'))}>{agent} (in Terminal)</button>}
        {!it.chat && <button onClick={pick(() => a.open(it, 'default'))}>Default app</button>}
        <hr />
        {it.chat && !it.fork && <button onClick={pick(() => a.archive(it))}>{it.chat.archived ? 'Unarchive' : 'Archive'}</button>}
        <button className="danger" onClick={pick(() => a.del(it))}
          title={it.fork ? 'Only this fork (and forks of it): the chat and its other forks stay' : it.forks ? 'The chat with all its forks' : undefined}>
          {it.fork ? 'Delete fork' : it.forks ? `Delete with its ${it.forks} ${it.forks === 1 ? 'fork' : 'forks'}` : 'Delete'}</button>
      </div>}
    </div>
  )
}
