import { AgentIcon } from './agentIcons.tsx'
import { OnScreen } from './OnScreen.tsx'
import { ChatPages } from './PageFrame.tsx'
// The list sidebar (left): in the chats view, every chat in the workspace, most recent first; in the
// documents view, a file browser (folders, "..", files) like JupyterLab's. A click opens the chat or the
// document; files that are not documents yet are listed dimmed. In Work, the file browser also lists
// the chats that worked in each folder, a click puts a chat or a file on the canvas (a PDF never read is
// read first), and what is on the canvas is marked.
import { useEffect, useMemo, useState } from 'react'
import { getDirs, when, type Dirs } from './api.ts'
import type { GraphTree, GraphTurn } from '../../core/src/forest.ts'
import type { Item } from './prepare.ts'
import { tilde } from './RootPicker.tsx'
import { ItemActions, ItemRow } from './ItemMenu.tsx'

export function ListSidebar({ docs, work, root, home, items, trees, turns, columns, onFocus, openGroup, onCanvas, onOpen, onOpenFull, onOpenPdf, onOpenFile, onClose, onChanged, onFork, showArchived }: {
  docs: boolean; work?: boolean; root: string; home: string; items: Item[]; trees: GraphTree[]; openGroup?: string
  /** Work: the columns on the canvas, in order (listed on top, with how each stands), the turns, and focusing one */
  columns?: string[]; turns?: GraphTurn[]; onFocus?: (group: string) => void
  /** Work: what is on the canvas */
  onCanvas?: Set<string>
  onOpen: (group: string) => void; onOpenFull?: (group: string) => void; onOpenPdf?: (path: string) => Promise<void>; onOpenFile?: (path: string) => Promise<void>; onClose: () => void
  /** after a ⋯ action: the graph read again */
  onChanged: () => void
  /** a chat forked: opened at its end, its prompt set to branch */
  onFork: (group: string) => void
  showArchived?: boolean
}) {
  const [filter, setFilter] = useState('')
  const [tick, setTick] = useState(0)                 // the folder read again after a ⋯ action
  trees = showArchived ? trees : trees.filter(t => !t.archived)
  return (
    <div className="listbar">
      <div className="lhead">
        <b>{docs ? 'Files' : 'Chats'}</b>
        <input value={filter} placeholder="filter" spellCheck={false} onChange={e => setFilter(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') setFilter('') }} />
        <button onClick={onClose} title="Hide the list">×</button>
      </div>
      <ItemActions onChanged={() => { setTick(t => t + 1); onChanged() }} onFork={onFork}>
      {work && columns && turns && <OnScreen groups={columns} trees={trees} turns={turns} openGroup={openGroup} onOpen={onFocus ?? onOpen} />}
      {docs ? <Files tick={tick} root={root} home={home} filter={filter} openGroup={openGroup} onOpen={onOpen}
        chats={work ? trees.filter(t => !t.doc && !t.agent && t.cwd).map(t => (t.title ? t : { ...t, title: items.filter(i => i.group === t.id).sort((a, b) => (a.ts < b.ts ? -1 : 1))[0]?.title ?? null })) : undefined} onCanvas={onCanvas} onOpenPdf={work ? onOpenPdf : undefined} onOpenFile={onOpenFile} />
        : <Chats items={items} trees={trees} root={root} home={home} filter={filter} openGroup={openGroup} onOpen={onOpen} onOpenFull={onOpenFull} />}
      </ItemActions>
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
    return [...last].filter(([g]) => byId.has(g)).map(([g, l]) => ({ g, ts: l.ts, n: l.n, title: byId.get(g)?.title || l.first.title || '(untitled)', cwd: byId.get(g)?.cwd, t: byId.get(g)! }))
      .sort((a, b) => (a.ts < b.ts ? 1 : -1))
  }, [items, trees])
  const [open, setOpen] = useState<Set<string>>(new Set())
  const expanded = open, flip = (id: string) => setOpen(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const f = filter.trim().toLowerCase()
  const shown = f ? list.filter(c => c.title.toLowerCase().includes(f) || (c.cwd ?? '').toLowerCase().includes(f)) : list
  const rel = (cwd?: string) => (!cwd ? '' : root && cwd.startsWith(root) ? cwd.slice(root.length).replace(/^\//, '') || '.' : tilde(cwd, home))
  return (
    <div className="lscroll">
      {shown.map(c => (
        <ItemRow key={c.g} it={{ key: `c:${c.g}`, label: c.title, target: { tree: c.g }, chat: { adapter: c.t.adapter, archived: c.t.archived } }}>
        <div className="lchat">
        {c.t.pages ? <button className={`lexp${expanded.has(c.g) ? ' open' : ''}`} title={`${c.t.pages} ${c.t.pages === 1 ? 'widget or artifact' : 'widgets and artifacts'} it made`} onClick={() => flip(c.g)}>▸</button> : <span className="lexp none" />}
        <button className={`lrow${c.g === openGroup ? ' on' : ''}${c.t.archived ? ' archived' : ''}`} onClick={() => onOpen(c.g)} title={`${c.cwd} · click: show on the canvas, again: open`}>
          <span className="lt"><AgentIcon t={c.t} />{c.title}</span>
          <span className="lm">{when(c.ts)} · {c.n} {c.n === 1 ? 'turn' : 'turns'}{rel(c.cwd) && rel(c.cwd) !== '.' ? ` · ${rel(c.cwd)}` : ''}{c.t.pages ? ` · ${c.t.pages} ${c.t.pages === 1 ? 'page' : 'pages'}` : ''}</span>
        </button></div>
        {expanded.has(c.g) && <ChatPages tree={c.g} />}</ItemRow>
      ))}
      {!shown.length && <div className="lnone">{f ? 'no chat matches' : 'no chats in this workspace'}</div>}
    </div>
  )
}

function Files({ tick, root, home, filter, openGroup, onOpen, chats, onCanvas, onOpenPdf, onOpenFile }: {
  onOpenFile?: (path: string) => Promise<void>
  tick: number; root: string; home: string; filter: string; openGroup?: string; onOpen: (group: string) => void; onOpenFull?: (group: string) => void
  chats?: GraphTree[]; onCanvas?: Set<string>; onOpenPdf?: (path: string) => Promise<void>
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [shown, setShown] = useState<Set<string>>(new Set())      // chats whose widgets and artifacts are listed under them
  const flip = (id: string) => setShown(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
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
  }, [dir, tick])
  const f = filter.trim().toLowerCase()
  const keep = (n: string) => !f || n.toLowerCase().includes(f)
  return (
    <>
      <div className="lpath" title={d?.path}>{d ? tilde(d.path, home) : '…'}</div>
      <div className="lscroll">
        {err && <div className="lnone">{err}</div>}
        {d?.parent && <button className="lrow dir" onClick={() => setDir(d.parent!)}><span className="lic">↰</span><span className="lt">..</span></button>}
        {d?.dirs.filter(keep).map(n => {
          const path = `${d.path.replace(/\/$/, '')}/${n}`
          return <ItemRow key={n} it={{ key: `d:${path}`, label: n, target: { path } }}>
            <button className="lrow dir" onClick={() => setDir(path)}><span className="lic">▸</span><span className="lt">{n}</span></button></ItemRow>
        })}
        {d && chats?.filter(c => c.cwd === d.path && keep(c.title ?? '')).map(c => (
          <ItemRow key={c.id} it={{ key: `c:${c.id}`, label: c.title || '(untitled)', target: { tree: c.id }, chat: { adapter: c.adapter, archived: c.archived } }}>
          <div className="lchat">
          {c.pages ? <button className={`lexp${shown.has(c.id) ? ' open' : ''}`} title={`${c.pages} ${c.pages === 1 ? 'widget or artifact' : 'widgets and artifacts'} it made`} onClick={() => flip(c.id)}>▸</button> : <span className="lexp none" />}
          <button className={`lrow file chat${onCanvas?.has(c.id) ? ' oncanvas' : ''}${c.id === openGroup ? ' on' : ''}`} title={onCanvas?.has(c.id) ? 'On the canvas: show it' : 'Put it on the canvas'}
            onClick={() => onOpen(c.id)}>
            <AgentIcon t={c} /><span className="lt">{c.title || '(untitled)'}</span>{c.pages ? <span className="lpn">{c.pages}</span> : null}
          </button></div>
          {shown.has(c.id) && <ChatPages tree={c.id} />}</ItemRow>
        ))}
        {d?.files?.filter(x => keep(x.name)).map(x => {
          const pdf = /\.pdf$/i.test(x.name), path = `${d.path.replace(/\/$/, '')}/${x.name}`
          const text = !pdf && !x.tree && /\.(md|markdown|txt|py|ipynb|jl|r|js|ts|tsx|jsx|sh|json|ya?ml|toml|tex|bib|c|cc|cpp|h|hpp|cu|rs|go|java|kt|scala|swift|cs|php|dart|css|html|xml|sql|lua|rb|m)$/i.test(x.name)
          const can = !!x.tree || (pdf && !!onOpenPdf) || text
          return (
            <ItemRow key={x.name} it={{ key: `f:${path}`, label: x.name, target: { path } }}>
            <button className={`lrow file${can ? '' : ' off'}${x.tree && onCanvas?.has(x.tree) ? ' oncanvas' : ''}${x.tree && x.tree === openGroup ? ' on' : ''}`} disabled={!can || busy === path}
              title={x.tree ? (onCanvas ? (onCanvas.has(x.tree) ? 'On the canvas: show it' : 'Put it on the canvas') : 'Open') : pdf ? (onOpenPdf ? 'Read it and put it on the canvas' : 'Not read yet: it is read when it is under the workspace') : text ? 'Read it and open it' : 'Not a document'}
              onClick={() => {
                if (x.tree) return onOpen(x.tree)
                if (pdf && onOpenPdf) { setBusy(path); onOpenPdf(path).catch(() => {}).finally(() => setBusy(null)) }
                else if (text) {                         // not read in yet (deep in the folder, or new): read it now
                  setBusy(path)
                  onOpenFile?.(path).catch(() => {}).finally(() => setBusy(null))
                }
              }}>
              <span className="lic">{pdf ? '▤' : /\.md$/i.test(x.name) ? '¶' : '·'}</span><span className="lt">{x.name}{busy === path ? ' · reading…' : ''}</span>
            </button></ItemRow>
          )
        })}
        {d && !d.dirs.length && !d.files?.length && !chats?.some(c => c.cwd === d.path) && <div className="lnone">empty folder</div>}
      </div>
    </>
  )
}
