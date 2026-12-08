// The list sidebar (left): in the chats view, every chat in the workspace, most recent first; in the
// documents view, a file browser (folders, "..", files) like JupyterLab's. A click opens the chat or the
// document; files that are not documents yet are listed dimmed.
import { useEffect, useMemo, useState } from 'react'
import { getDirs, when, type Dirs } from './api.ts'
import type { GraphTree } from '../../core/src/forest.ts'
import type { Item } from './prepare.ts'
import { tilde } from './RootPicker.tsx'

export function ListSidebar({ docs, root, home, items, trees, openGroup, onOpen, onClose }: {
  docs: boolean; root: string; home: string; items: Item[]; trees: GraphTree[]; openGroup?: string
  onOpen: (group: string) => void; onClose: () => void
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
      {docs ? <Files root={root} home={home} filter={filter} openGroup={openGroup} onOpen={onOpen} />
        : <Chats items={items} trees={trees} root={root} home={home} filter={filter} openGroup={openGroup} onOpen={onOpen} />}
    </div>
  )
}

function Chats({ items, trees, root, home, filter, openGroup, onOpen }: {
  items: Item[]; trees: GraphTree[]; root: string; home: string; filter: string; openGroup?: string; onOpen: (group: string) => void
}) {
  const list = useMemo(() => {
    const byId = new Map(trees.map(t => [t.id, t]))
    const last = new Map<string, { ts: string; n: number }>()
    for (const t of items) {
      if ((t.kind as string) === 'draft') continue
      const l = last.get(t.group)
      last.set(t.group, { ts: !l || t.last_ts > l.ts ? t.last_ts : l.ts, n: (l?.n ?? 0) + 1 })
    }
    return [...last].map(([g, l]) => ({ g, ...l, title: byId.get(g)?.title || '(untitled)', cwd: byId.get(g)?.cwd }))
      .sort((a, b) => (a.ts < b.ts ? 1 : -1))
  }, [items, trees])
  const f = filter.trim().toLowerCase()
  const shown = f ? list.filter(c => c.title.toLowerCase().includes(f) || (c.cwd ?? '').toLowerCase().includes(f)) : list
  const rel = (cwd?: string) => (!cwd ? '' : root && cwd.startsWith(root) ? cwd.slice(root.length).replace(/^\//, '') || '.' : tilde(cwd, home))
  return (
    <div className="lscroll">
      {shown.map(c => (
        <button key={c.g} className={`lrow${c.g === openGroup ? ' on' : ''}`} onClick={() => onOpen(c.g)} title={c.cwd}>
          <span className="lt">{c.title}</span>
          <span className="lm">{when(c.ts)} · {c.n} {c.n === 1 ? 'turn' : 'turns'}{rel(c.cwd) && rel(c.cwd) !== '.' ? ` · ${rel(c.cwd)}` : ''}</span>
        </button>
      ))}
      {!shown.length && <div className="lnone">{f ? 'no chat matches' : 'no chats in this workspace'}</div>}
    </div>
  )
}

function Files({ root, home, filter, openGroup, onOpen }: { root: string; home: string; filter: string; openGroup?: string; onOpen: (group: string) => void }) {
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
        {d?.files?.filter(x => keep(x.name)).map(x => (
          <button key={x.name} className={`lrow file${x.tree ? '' : ' off'}${x.tree && x.tree === openGroup ? ' on' : ''}`} disabled={!x.tree}
            title={x.tree ? 'Open' : /\.pdf$/i.test(x.name) ? 'Not read yet: it is read when it is under the workspace' : 'Not a document'}
            onClick={() => x.tree && onOpen(x.tree)}>
            <span className="lic">{/\.pdf$/i.test(x.name) ? '▤' : /\.md$/i.test(x.name) ? '¶' : '·'}</span><span className="lt">{x.name}</span>
          </button>
        ))}
        {d && !d.dirs.length && !d.files?.length && <div className="lnone">empty folder</div>}
      </div>
    </>
  )
}
