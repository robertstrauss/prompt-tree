// The list sidebar (left): in the chats view, every chat in the workspace, most recent first; in the
// documents view, a file browser (folders, "..", files) like JupyterLab's. A click opens the chat or the
// document; files that are not documents yet are listed dimmed. In Work, the file browser also lists
// the chats that worked in each folder, a click puts a chat or a file on the canvas (a PDF never read is
// read first), and what is on the canvas is marked.
import { useEffect, useMemo, useState } from 'react'
import { getDirs, when, type Dirs } from './api.ts'
import type { GraphTree } from '../../core/src/forest.ts'
import type { Item } from './prepare.ts'
import { tilde } from './RootPicker.tsx'

export function ListSidebar({ docs, work, root, home, items, trees, openGroup, onCanvas, onOpen, onOpenFull, onOpenPdf, onClose }: {
  docs: boolean; work?: boolean; root: string; home: string; items: Item[]; trees: GraphTree[]; openGroup?: string
  /** Work: what is on the canvas */
  onCanvas?: Set<string>
  onOpen: (group: string) => void; onOpenFull?: (group: string) => void; onOpenPdf?: (path: string) => Promise<void>; onClose: () => void
}) {
  const [filter, setFilter] = useState('')
  return (
    <div className="listbar">
      <div className="lhead">
        <b>{docs ? 'Files' : 'Chats'}</b>
        <input value={filter} placeholder="filter" spellCheck={false} onChange={e => setFilter(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') setFilter('') }} />
        <button onClick={onClose} title="Hide the list">×</button>
      </div>
      {docs ? <Files root={root} home={home} filter={filter} openGroup={openGroup} onOpen={onOpen} onOpenFull={onOpenFull}
        chats={work ? trees.filter(t => !t.doc && !t.agent && t.cwd).map(t => (t.title ? t : { ...t, title: items.filter(i => i.group === t.id).sort((a, b) => (a.ts < b.ts ? -1 : 1))[0]?.title ?? null })) : undefined} onCanvas={onCanvas} onOpenPdf={work ? onOpenPdf : undefined} />
        : <Chats items={items} trees={trees} root={root} home={home} filter={filter} openGroup={openGroup} onOpen={onOpen} onOpenFull={onOpenFull} />}
    </div>
  )
}

function Chats({ items, trees, root, home, filter, openGroup, onOpen, onOpenFull }: {
  items: Item[]; trees: GraphTree[]; root: string; home: string; filter: string; openGroup?: string; onOpen: (group: string) => void; onOpenFull?: (group: string) => void
}) {
  const list = useMemo(() => {
    const byId = new Map(trees.map(t => [t.id, t]))
    const last = new Map<string, { ts: string; n: number; first: Item }>()
    for (const t of items) {
      if ((t.kind as string) === 'draft') continue
      const l = last.get(t.group)
      last.set(t.group, { ts: !l || t.last_ts > l.ts ? t.last_ts : l.ts, n: (l?.n ?? 0) + 1, first: !l || t.ts < l.first.ts ? t : l.first })
    }
    // (untitled: named by its first turn)
    return [...last].map(([g, l]) => ({ g, ts: l.ts, n: l.n, title: byId.get(g)?.title || l.first.title || '(untitled)', cwd: byId.get(g)?.cwd }))
      .sort((a, b) => (a.ts < b.ts ? 1 : -1))
  }, [items, trees])
  const f = filter.trim().toLowerCase()
  const shown = f ? list.filter(c => c.title.toLowerCase().includes(f) || (c.cwd ?? '').toLowerCase().includes(f)) : list
  const rel = (cwd?: string) => (!cwd ? '' : root && cwd.startsWith(root) ? cwd.slice(root.length).replace(/^\//, '') || '.' : tilde(cwd, home))
  return (
    <div className="lscroll">
      {shown.map(c => (
        <button key={c.g} className={`lrow${c.g === openGroup ? ' on' : ''}`} onClick={() => onOpen(c.g)} onDoubleClick={() => onOpenFull?.(c.g)} title={`${c.cwd} · click: show on the canvas, double-click: open`}>
          <span className="lt">{c.title}</span>
          <span className="lm">{when(c.ts)} · {c.n} {c.n === 1 ? 'turn' : 'turns'}{rel(c.cwd) && rel(c.cwd) !== '.' ? ` · ${rel(c.cwd)}` : ''}</span>
        </button>
      ))}
      {!shown.length && <div className="lnone">{f ? 'no chat matches' : 'no chats in this workspace'}</div>}
    </div>
  )
}

function Files({ root, home, filter, openGroup, onOpen, onOpenFull, chats, onCanvas, onOpenPdf }: {
  root: string; home: string; filter: string; openGroup?: string; onOpen: (group: string) => void; onOpenFull?: (group: string) => void
  chats?: GraphTree[]; onCanvas?: Set<string>; onOpenPdf?: (path: string) => Promise<void>
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [dir, setDir] = useState(root || home)
  useEffect(() => { setDir(root || home) }, [root, home])
  const [d, setD] = useState<Dirs | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    if (!dir) return
    let live = true
    setErr(null)
    getDirs(dir, true).then(x => live && setD(x), e => live && setErr((e as Error).message))
    return () => { live = false }
  }, [dir])
  const f = filter.trim().toLowerCase()
  const keep = (n: string) => !f || n.toLowerCase().includes(f)
  return (
    <>
      <div className="lpath" title={d?.path}>{d ? tilde(d.path, home) : '…'}</div>
      <div className="lscroll">
        {err && <div className="lnone">{err}</div>}
        {d?.parent && <button className="lrow dir" onClick={() => setDir(d.parent!)}><span className="lic">↰</span><span className="lt">..</span></button>}
        {d?.dirs.filter(keep).map(n => (
          <button key={n} className="lrow dir" onClick={() => setDir(`${d.path.replace(/\/$/, '')}/${n}`)}><span className="lic">▸</span><span className="lt">{n}</span></button>
        ))}
        {d && chats?.filter(c => c.cwd === d.path && keep(c.title ?? '')).map(c => (
          <button key={c.id} className={`lrow file chat${onCanvas?.has(c.id) ? ' oncanvas' : ''}${c.id === openGroup ? ' on' : ''}`} title={onCanvas?.has(c.id) ? 'On the canvas: show it' : 'Put it on the canvas'}
            onClick={() => onOpen(c.id)} onDoubleClick={() => onOpenFull?.(c.id)}>
            <span className="lic">💬</span><span className="lt">{c.title || '(untitled)'}</span>
          </button>
        ))}
        {d?.files?.filter(x => keep(x.name)).map(x => {
          const pdf = /\.pdf$/i.test(x.name), path = `${d.path.replace(/\/$/, '')}/${x.name}`
          const can = !!x.tree || (pdf && !!onOpenPdf)
          return (
            <button key={x.name} className={`lrow file${can ? '' : ' off'}${x.tree && onCanvas?.has(x.tree) ? ' oncanvas' : ''}${x.tree && x.tree === openGroup ? ' on' : ''}`} disabled={!can || busy === path}
              title={x.tree ? (onCanvas ? (onCanvas.has(x.tree) ? 'On the canvas: show it' : 'Put it on the canvas') : 'Open') : pdf ? (onOpenPdf ? 'Read it and put it on the canvas' : 'Not read yet: it is read when it is under the workspace') : 'Not a document'}
              onClick={() => {
                if (x.tree) return onOpen(x.tree)
                if (pdf && onOpenPdf) { setBusy(path); onOpenPdf(path).catch(() => {}).finally(() => setBusy(null)) }
              }} onDoubleClick={() => { if (x.tree) onOpenFull?.(x.tree) }}>
              <span className="lic">{pdf ? '▤' : /\.md$/i.test(x.name) ? '¶' : '·'}</span><span className="lt">{x.name}{busy === path ? ' · reading…' : ''}</span>
            </button>
          )
        })}
        {d && !d.dirs.length && !d.files?.length && !chats?.some(c => c.cwd === d.path) && <div className="lnone">empty folder</div>}
      </div>
    </>
  )
}
