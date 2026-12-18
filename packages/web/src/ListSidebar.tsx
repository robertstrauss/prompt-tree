import { AgentIcon } from './agentIcons.tsx'
import { OnScreen } from './OnScreen.tsx'
import { ChatPages } from './PageFrame.tsx'
// The list sidebar (left): in the chats view, every chat in the workspace, most recent first; in the
// documents view, a file browser (folders, "..", files) like JupyterLab's. A click opens the chat or the
// document; files that are not documents yet are listed dimmed. In Work, the file browser also lists
// the chats that worked in each folder, a click puts a chat or a file on the canvas (a PDF never read is
// read first), and what is on the canvas is marked.
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { forkForest, type ForkNode } from './forks.ts'
import { getDirs, when, type Dirs, type ListState } from './api.ts'
import type { GraphTree, GraphTurn } from '../../core/src/forest.ts'
import type { Item } from './prepare.ts'
import { tilde } from './RootPicker.tsx'
import { ItemRow, useItemTick } from './ItemMenu.tsx'

export function ListSidebar({ docs, work, root, home, items, trees, turns, columns, onFocus, openGroup, openTurn, onCanvas, onOpen, onOpenTurn, onOpenPdf, onOpenFile, onClose, showArchived, listState, onListState, onHover }: {
  docs: boolean; work?: boolean; root: string; home: string; items: Item[]; trees: GraphTree[]; openGroup?: string
  /** the turn open now: its fork is marked in the list */
  openTurn?: string
  /** a fork (a branch of a chat): opened at its newest turn */
  onOpenTurn: (t: GraphTurn) => void
  /** Work: the columns on the canvas, in order (listed on top, with how each stands), the turns, and focusing one */
  columns?: string[]; turns?: GraphTurn[]; onFocus?: (group: string) => void
  /** Work: what is on the canvas */
  onCanvas?: Set<string>
  onOpen: (group: string, at?: string) => void; onOpenFull?: (group: string) => void; onOpenPdf?: (path: string) => Promise<void>; onOpenFile?: (path: string) => Promise<void>; onClose: () => void
  showArchived?: boolean
  /** Work: the file list's folder and the unfolded chats, kept in the workspace (else not kept) */
  listState?: ListState; onListState?: (s: ListState) => void
  /** the chat (group) whose row the pointer is on, or null */
  onHover?: (group: string | null) => void
}) {
  const [filter, setFilter] = useState('')
  const tick = useItemTick()                          // the folder read again after a ⋯ action
  // (kept from render to render: the fork tree is built again only when the chats or turns change, not
  // at every redraw of the app, which for thousands of turns made opening a chat slow)
  const all = trees
  trees = useMemo(() => (showArchived ? all : all.filter(t => !t.archived)), [all, showArchived])
  const itemsRef = useRef(items); itemsRef.current = items
  const forest = useMemo(() => {
    const first = new Map<string, Item>()
    for (const i of itemsRef.current) { const f = first.get(i.group); if ((i.kind as string) !== 'draft' && (!f || i.ts < f.ts)) first.set(i.group, i) }
    return forkForest(trees, turns ?? [], g => first.get(g)?.began ?? first.get(g)?.title)
  }, [trees, turns])
  // a chat's own row: the end of its main line (not its newest fork); a fork: its own newest turn
  const openNode = (n: ForkNode) => (!n.latest ? onOpen(n.group) : n.root ? onOpen(n.group, n.latest.id) : onOpenTurn(n.latest))
  // the open turn's fork is marked (the chat itself, when it is on its main line)
  const on = (n: ForkNode) => (openTurn ? forest.at.get(openTurn) === n : n.root && n.group === openGroup)
  // Work: what is unfolded and the file list's folder are the workspace's (kept with it)
  const stateRef = useRef(listState); stateRef.current = listState
  const unfold = useMemo(() => {
    if (!listState || !onListState) return null
    const set = new Set(listState.unfolded ?? [])
    return { has: (id: string) => set.has(id), toggle: (id: string) => {
      const s = new Set(stateRef.current?.unfolded ?? [])
      if (!s.delete(id)) s.add(id)
      onListState({ ...stateRef.current, unfolded: [...s] })
    } }
  }, [!!listState, listState?.unfolded, onListState])  // eslint-disable-line react-hooks/exhaustive-deps
  const rel = (p: string) => (root && (p === root || p.startsWith(root + '/')) ? p.slice(root.length + 1) || '.' : p)
  const savedDir = listState?.files ? (listState.files.startsWith('/') ? listState.files : listState.files === '.' ? root : `${root}/${listState.files}`) : undefined
  return (
    <Unfold.Provider value={unfold}>
    <div className="listbar" onMouseOver={onHover && (e => onHover((e.target as HTMLElement).closest?.('[data-group]')?.getAttribute('data-group') ?? null))} onMouseLeave={onHover && (() => onHover(null))}>
      <div className="lhead">
        <b>{docs ? 'Files' : 'Chats'}</b>
        <input value={filter} placeholder="filter" spellCheck={false} onChange={e => setFilter(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') setFilter('') }} />
        <button onClick={onClose} title="Hide the list">×</button>
      </div>
      {work && columns && turns && <OnScreen groups={columns} items={items} trees={trees} turns={turns} openGroup={openGroup} onOpen={onFocus ?? onOpen} forest={forest} openNode={openNode} on={on} />}
      {docs ? <Files tick={tick} root={root} home={home} filter={filter} onOpen={onOpen} openGroup={openGroup}
        saved={savedDir} onDir={listState && onListState ? p => onListState({ ...stateRef.current, files: rel(p) }) : undefined}
        forest={work ? forest : undefined} openNode={openNode} on={on} onCanvas={onCanvas} onOpenPdf={work ? onOpenPdf : undefined} onOpenFile={onOpenFile} />
        : <Chats items={items} forest={forest} root={root} home={home} filter={filter} openNode={openNode} on={on} />}
    </div>
    </Unfold.Provider>
  )
}
/** The forks inside a chat's own tree, at any depth (not chats seeded from it: those are chats of their own). */
const branches = (n: ForkNode): number => n.kids.reduce((s, k) => s + (k.root || k.section ? 0 : 1 + branches(k)), 0)
/** Which rows are unfolded, when something keeps it (the workspace); else each row keeps its own. */
const Unfold = createContext<{ has: (id: string) => boolean; toggle: (id: string) => void } | null>(null)

function Chats({ items, forest, root, home, filter, openNode, on }: {
  items: Item[]; forest: ReturnType<typeof forkForest>; root: string; home: string; filter: string; openNode: (n: ForkNode) => void; on: (n: ForkNode) => boolean
}) {
  // the chats with turns in this workspace (or a fork that has), newest first
  const counts = useMemo(() => {
    const m = new Map<string, number>()
    for (const t of items) if ((t.kind as string) !== 'draft') m.set(t.group, (m.get(t.group) ?? 0) + 1)
    return m
  }, [items])
  const has = (n: ForkNode): boolean => counts.has(n.group) || n.kids.some(has)
  const f = filter.trim().toLowerCase()
  const match = (n: ForkNode): boolean => n.title.toLowerCase().includes(f) || (n.t.cwd ?? '').toLowerCase().includes(f) || n.kids.some(match)
  const shown = forest.roots.filter(n => has(n) && (!f || match(n))).sort((a, b) => (a.ts < b.ts ? 1 : -1))
  const rel = (cwd?: string) => (!cwd ? '' : root && cwd.startsWith(root) ? cwd.slice(root.length).replace(/^\//, '') || '.' : tilde(cwd, home))
  return (
    <div className="lscroll">
      {shown.map(n => <ForkRows key={n.id} n={n} depth={0} open={!!f} openNode={openNode} on={on} keep={f ? match : undefined}
        row={x => <>
          <span className="lt"><AgentIcon t={x.t} />{x.title}</span>
          <span className="lm">{when(x.ts)}{x.root ? ` · ${counts.get(x.group) ?? 0} ${counts.get(x.group) === 1 ? 'turn' : 'turns'}` : x.section ? ' · in this chat' : ' · fork'}{x.root && rel(x.t.cwd) && rel(x.t.cwd) !== '.' ? ` · ${rel(x.t.cwd)}` : ''}{x.root && x.t.pages ? ` · ${x.t.pages} ${x.t.pages === 1 ? 'page' : 'pages'}` : ''}</span>
        </>} />)}
      {!shown.length && <div className="lnone">{f ? 'no chat matches' : 'no chats in this workspace'}</div>}
    </div>
  )
}

/** A chat and, unfolded with its arrow, its widgets and artifacts and its forks (each a row of its own,
 *  with its own ⋯ menu: renamed, forked, deleted on its own), down to any depth. */
export function ForkRows({ n, depth, open: openAll, openNode, on, row, keep, only, className = 'lrow' }: {
  n: ForkNode; depth: number; open?: boolean; openNode: (n: ForkNode) => void; on: (n: ForkNode) => boolean
  row: (n: ForkNode) => ReactNode; keep?: (n: ForkNode) => boolean
  /** which forks to list under it (the rest are listed elsewhere: a chat seeded from it, working in another folder) */
  only?: (n: ForkNode) => boolean; className?: string
}) {
  const u = useContext(Unfold), [mine, setMine] = useState(false)
  const open = u ? u.has(n.id) : mine, setOpen = () => (u ? u.toggle(n.id) : setMine(o => !o))
  const kids = n.kids.filter(k => (!only || only(k)) && (!keep || keep(k)))
  const pages = n.root && !!n.t.pages
  const unfolded = open || (!!openAll && kids.length > 0)
  // another agent's turns within the chat: part of it, so no menu of their own
  if (n.section) return (
    <div className="lrow-wrap"><div className="lchat" data-group={n.group} style={{ paddingLeft: depth * 14 }}><span className="lexp none" />
      <button className={`${className} fork`} onClick={() => openNode(n)} title={`${n.title}\nanswered within this chat · click: open its newest turn there`}>{row(n)}</button></div></div>)
  const nf = kids.filter(k => !k.section).length, ns = kids.length - nf
  return (<>
    <ItemRow it={{ key: `c:${n.id}`, label: n.title, target: { tree: n.group }, chat: { adapter: n.t.adapter, archived: n.t.archived }, ...(n.turn ? { fork: n.turn } : { forks: branches(n) }) }}>
      <div className="lchat" data-group={n.group} style={depth ? { paddingLeft: depth * 14 } : undefined}>
        {kids.length || pages ? <button className={`lexp${unfolded ? ' open' : ''}`} onClick={setOpen}
          title={[nf && `${nf} ${nf === 1 ? 'fork' : 'forks'}`, ns && `${ns} other ${ns === 1 ? 'agent' : 'agents'} in it`, pages && `${n.t.pages} ${n.t.pages === 1 ? 'widget or artifact' : 'widgets and artifacts'}`].filter(Boolean).join(', ')}>▸</button>
          : <span className="lexp none" />}
        <button className={`${className}${on(n) ? ' on' : ''}${n.t.archived ? ' archived' : ''}${n.root ? '' : ' fork'}`} onClick={() => openNode(n)}
          title={`${n.root ? n.t.cwd ?? '' : 'a fork of this chat'} · click: open`}>{row(n)}</button>
      </div>
    </ItemRow>
    {unfolded && pages && <div style={depth ? { paddingLeft: depth * 14 } : undefined}><ChatPages tree={n.group} /></div>}
    {unfolded && kids.map(k => <ForkRows key={k.id} n={k} depth={depth + 1} open={openAll} openNode={openNode} on={on} row={row} keep={keep} only={only} className={className} />)}
  </>)
}

function Files({ tick, root, home, filter, openGroup, onOpen, forest, openNode, on, onCanvas, onOpenPdf, onOpenFile, saved, onDir }: {
  onOpenFile?: (path: string) => Promise<void>
  /** the folder kept for it (the workspace's), and where it goes as it changes */
  saved?: string; onDir?: (path: string) => void
  tick: number; root: string; home: string; filter: string; openGroup?: string; onOpen: (group: string) => void
  /** Work: the chats in each folder, their forks folded under them */
  forest?: ReturnType<typeof forkForest>; openNode: (n: ForkNode) => void; on: (n: ForkNode) => boolean
  onCanvas?: Set<string>; onOpenPdf?: (path: string) => Promise<void>
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [dir, setDirState] = useState(saved || root || home)
  useEffect(() => { setDirState(saved || root || home) }, [root, home, saved])
  const setDir = (p: string) => { setDirState(p); onDir?.(p) }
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
  // the chats that worked here: a fork in its chat's folder folds under it; one that works in another
  // folder is listed there (as a chat of its own there)
  const here = useMemo(() => {
    if (!forest || !d) return []
    const live = (t: GraphTree) => !t.doc && !t.agent && !!t.cwd
    const out: ForkNode[] = []
    const walk = (n: ForkNode, under: boolean) => {
      const at = n.root && live(n.t) && n.t.cwd === d.path
      if (at && !under) out.push(n)
      for (const k of n.kids) walk(k, n.root ? at : under)
    }
    for (const r of forest.roots) walk(r, false)
    const match = (n: ForkNode): boolean => keep(n.title) || n.kids.some(match)
    return out.filter(match).sort((a, b) => (a.ts < b.ts ? 1 : -1))
  }, [forest, d, f])  // eslint-disable-line react-hooks/exhaustive-deps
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
        {d && here.map(n => <ForkRows key={n.id} n={n} depth={0} openNode={openNode} on={on} className={`lrow file chat${onCanvas?.has(n.group) ? ' oncanvas' : ''}`}
          only={k => !k.root || k.t.cwd === d.path}
          row={x => <><AgentIcon t={x.t} /><span className="lt">{x.title}</span>{x.root && x.t.pages ? <span className="lpn">{x.t.pages}</span> : null}</>} />)}
        {d?.files?.filter(x => keep(x.name)).map(x => {
          const pdf = /\.pdf$/i.test(x.name), path = `${d.path.replace(/\/$/, '')}/${x.name}`
          const text = !pdf && !x.tree && /\.(md|markdown|txt|py|ipynb|jl|r|js|ts|tsx|jsx|sh|json|ya?ml|toml|tex|bib|c|cc|cpp|h|hpp|cu|rs|go|java|kt|scala|swift|cs|php|dart|css|html|xml|sql|lua|rb|m)$/i.test(x.name)
          const can = !!x.tree || (pdf && !!onOpenPdf) || text
          return (
            <ItemRow key={x.name} it={{ key: `f:${path}`, label: x.name, target: { path } }}>
            <button data-group={x.tree || undefined} className={`lrow file${can ? '' : ' off'}${x.tree && onCanvas?.has(x.tree) ? ' oncanvas' : ''}${x.tree && x.tree === openGroup ? ' on' : ''}`} disabled={!can || busy === path}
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
        {d && !d.dirs.length && !d.files?.length && !here.length && <div className="lnone">empty folder</div>}
      </div>
    </>
  )
}
