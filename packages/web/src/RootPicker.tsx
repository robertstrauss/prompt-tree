// The root folder (the workspace), top center over the canvas: only chats whose working directory is
// inside it show. Its path in grey; a click (or ⌘O) opens a folder browser with the cursor in its
// field. Typing filters the subfolders (case-insensitive substring); ↑↓ move through the list, the
// first match is selected, ↵ enters the selected folder (it becomes the root, and its subfolders
// list), ⌫ in an empty field goes up. A path (starting with / or ~) goes there. When nothing
// matches, the one option is to create that folder, which then opens a prompt for a new chat in it.
// ⊕ beside the name opens a new chat's prompt in the root (its folder can be changed there).
import * as keys from './keys.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getDirs, getZotero, makeDir, type Dirs } from './api.ts'
import { within } from './dirtree.ts'

export const tilde = (p: string, home: string) => (home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p)
const isPath = (s: string) => /^[~/]/.test(s)
const join = (a: string, b: string) => (a === '/' ? `/${b}` : `${a}/${b}`)

export const PLUS = <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><circle cx="8" cy="8" r="6.6" /><path d="M8 5v6M5 8h6" /></svg>

type Opt = { k: 'up' | 'dir'; path: string; label: string; n?: number } | { k: 'open' | 'create'; path: string; label: string }

export function RootPicker({ root, cwds, home, docs, onPick, onNew, onStart }: {
  root: string; cwds: string[]; home: string; docs?: boolean; onPick: (root: string) => void
  /** the startup screen: the browser always open in the middle; ↵ on an empty field opens this folder */
  onStart?: (root: string) => void
  /** start a new chat in this folder (it exists) */
  onNew: (dir: string) => void
}) {
  const [open, setOpen] = useState(false)
  // documents: the Zotero library (its attachment folder) in place of every chat
  const [zotero, setZotero] = useState<string | null>(null)
  useEffect(() => { if (docs) getZotero().then(setZotero) }, [docs])
  const [at, setAt] = useState<Dirs | null>(null)
  const [typed, setTyped] = useState('')
  const [probe, setProbe] = useState<{ q: string; d: Dirs | null } | null>(null)   // a typed path: is it a folder?
  const [sel, setSel] = useState(0)
  const [err, setErr] = useState<string | null>(null)
  const pane = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const go = (path?: string) => getDirs(path).then(d => { setAt(d); setTyped(''); setErr(null) }, e => setErr((e as Error).message))
  const start = () => {
    setOpen(true); setErr(null)
    getDirs(root || undefined).then(d => { setAt(d); setTyped('') }, e => setErr((e as Error).message))
    requestAnimationFrame(() => input.current?.focus())
  }
  useEffect(() => {                                  // ⌘O opens it
    const k = (e: KeyboardEvent) => {
      if (keys.is(e, 'newIn')) { e.preventDefault(); setOpen(false); onNew(root || home) }
      else if (keys.is(e, 'folder')) { e.preventDefault(); start() }
    }
    addEventListener('keydown', k)
    return () => removeEventListener('keydown', k)
  })
  useEffect(() => { if (onStart) start() }, [])     // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {                                  // a click elsewhere closes it
    if (!open || onStart) return
    const down = (e: PointerEvent) => { if (!pane.current?.contains(e.target as Node)) setOpen(false) }
    addEventListener('pointerdown', down, true)
    return () => removeEventListener('pointerdown', down, true)
  }, [open])
  // a typed path: look it up (debounced)
  useEffect(() => {
    const q = typed.trim()
    if (!isPath(q)) { setProbe(null); return }
    const t = setTimeout(() => getDirs(q.replace(/\/+$/, '') || '/').then(d => setProbe({ q, d }), () => setProbe({ q, d: null })), 150)
    return () => clearTimeout(t)
  }, [typed])

  const count = (dir: string) => cwds.filter(c => within(c, dir)).length
  const opts: Opt[] = useMemo(() => {
    if (!at) return []
    const q = typed.trim()
    if (isPath(q)) {
      if (!probe || probe.q !== q) return []
      const p = probe.d?.path
      return p ? [{ k: 'open', path: p, label: `Open ${tilde(p, at.home)}` }]
        : [{ k: 'create', path: q, label: `Create new directory at ${q}` }]
    }
    const sub = at.dirs.filter(n => n.toLowerCase().includes(q.toLowerCase()))
      .map(n => ({ k: 'dir' as const, path: join(at.path, n), label: n })).map(d => ({ ...d, n: count(d.path) }))
      .sort((a, b) => +(b.n > 0) - +(a.n > 0))
    if (q && !sub.length) return [{ k: 'create', path: join(at.path, q), label: `Create new directory at ${tilde(join(at.path, q), at.home)}` }]
    return [...(at.parent && !q ? [{ k: 'up' as const, path: at.parent, label: `‹ ${tilde(at.parent, at.home)}` }] : []), ...sub]
  }, [at, typed, probe, open, cwds])                 // eslint-disable-line react-hooks/exhaustive-deps
  // the first match is selected (not "up")
  useEffect(() => { setSel(opts[0]?.k === 'up' && opts.length > 1 ? 1 : 0) }, [opts])
  useEffect(() => { (list.current?.children[sel] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' }) }, [sel])

  const choose = async (o: Opt | undefined) => {
    if (!o) return
    try {
      if (o.k === 'create') {
        const { path } = await makeDir(o.path)
        onPick(path); onNew(path); setOpen(false)
      } else { onPick(o.path); await go(o.path) }      // enter it: the root follows, its subfolders list
    } catch (e) { setErr((e as Error).message) }
  }
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(i => Math.min(opts.length - 1, i + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(i => Math.max(0, i - 1)) }
    else if (e.key === 'Enter' && onStart && at && !typed.trim()) { e.preventDefault(); onPick(at.path); onStart(at.path) }
    else if (e.key === 'Enter') { e.preventDefault(); choose(opts[sel]) }
    else if (e.key === 'Escape') { e.preventDefault(); if (!onStart) setOpen(false) }
    else if (e.key === 'Backspace' && !typed && at?.parent) { e.preventDefault(); onPick(at.parent); go(at.parent) }
  }

  return (
    <div className={`rootpick${onStart ? ' center' : ''}`} ref={pane} onPointerDown={e => e.stopPropagation()}>
      {!onStart && <div className="rp-head">
        <button className="rootpath" title="The workspace: only chats that worked in this folder show (⌘O)" onClick={() => (open ? setOpen(false) : start())}>
          <bdi>{zotero && root === zotero ? 'Zotero library' : root ? tilde(root, home) : 'all chats'}</bdi>
        </button>
        <button className="rp-plus" title="New chat in this folder (⌘⇧O)" onClick={() => { setOpen(false); onNew(root || home) }}>{PLUS}</button>
      </div>}
      {open && (
        <div className="rootpane">
          {at && <div className="rp-at">{tilde(at.path, at.home)}</div>}
          <input ref={input} value={typed} spellCheck={false} onChange={e => setTyped(e.target.value)} onKeyDown={key}
            placeholder="filter, or a path (/ or ~)" aria-label="Folder" />
          {err && <div className="rp-err">{err}</div>}
          <div className="rp-list" ref={list}>
            {opts.map((o, i) => (
              <button key={o.k + o.path} className={`rp-dir ${o.k}${i === sel ? ' sel' : ''}${o.k === 'dir' && !o.n ? ' empty' : ''}`}
                onMouseMove={() => setSel(i)} onClick={() => choose(o)}>
                <span>{o.label}</span>{o.k === 'dir' && o.n! > 0 && <span className="rp-n">{o.n}</span>}
              </button>
            ))}
            {at && !opts.length && !isPath(typed.trim()) && <div className="rp-none">no subfolders</div>}
          </div>
          <div className="rp-bar">
            {onStart ? null : docs && zotero
              ? <button className="rp-all" onClick={() => { onPick(zotero); setOpen(false) }} title={`The PDFs in Zotero's library (${tilde(zotero, home)})`}>Zotero library</button>
              : <button className="rp-all" onClick={() => { onPick(''); setOpen(false) }} title="Every chat, coding or not">All chats</button>}
            {onStart && at && <button className="rp-use" onClick={() => { onPick(at.path); onStart(at.path) }}>Open this folder</button>}
            <span className="rp-keys">{onStart ? '↵ (empty) open · type, ↵ go in · ⌫ up' : '↑↓ select · ↵ enter · ⌫ up · esc'}</span>
          </div>
        </div>
      )}
    </div>
  )
}
