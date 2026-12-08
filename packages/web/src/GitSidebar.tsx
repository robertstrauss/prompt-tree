// Git history beside the canvas (SPEC §6): the commit graph of the repository the conversation in
// view worked in, laid out by the same engine as the chats (commits as items, first parents as
// edges, branch lanes). Each commit an agent made links to its turn. In timeline mode its rows are
// the canvas's time rows, so it scrolls with the canvas and a commit sits level with the chat that
// made it.
import { useEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react'
import { layout } from '../../core/src/layout.ts'
import { GIT_ROW, type CanvasApi } from './Canvas.tsx'
import type { Commit, Repo, Turn } from './api.ts'
import { repoFor } from './dirtree.ts'
import { tilde } from './RootPicker.tsx'

const LANE = 14, PAD = 10, GRAPH_MAX = 110, CARD_H = 40   // graph squeezed to at most GRAPH_MAX px; card rows outside the timeline

interface Props {
  api: RefObject<CanvasApi | null>
  timeline: boolean
  repos: Repo[]
  home: string
  repo: string | null
  pinned: boolean
  commits: Commit[] | null
  error: string | null
  turnsById: Map<string, Turn>
  groupTitle: (group: string) => string
  selected: string | null
  onRepo: (root: string | null, pinned: boolean) => void
  /** the chat open full screen, with its folder: automatic mode shows its repository */
  focus?: { group: string; cwd?: string }
  onCommit: (sha: string) => void
  onTurn: (turnId: string) => void
  onClose: () => void
}

export function GitSidebar({ api, timeline, repos, home, repo, pinned, commits, error, turnsById, groupTitle, selected, onRepo, onCommit, onTurn, onClose, focus }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const [offset, setOffset] = useState(0)        // own scroll, outside the timeline
  const [height, setHeight] = useState(600)
  const stuckToEnd = useRef(true)

  // follow the canvas: redraw on its view changes (timeline), pick the repository of the chat in view
  useEffect(() => {
    let frame = 0, t = 0
    const follow = () => {
      if (pinned) return
      if (focus) { const r = repoFor(repos, focus.group, focus.cwd); if (r && r.root !== repo) onRepo(r.root, false); return }
      const mid = api.current?.middle(), turn = mid && turnsById.get(mid)
      const r = turn && repos.find(r => r.groups.includes(turn.group))
      if (r && r.root !== repo) onRepo(r.root, false)
    }
    t = window.setTimeout(follow, 300)
    const off = api.current?.listen(() => {
      if (timeline && !frame) frame = requestAnimationFrame(() => { frame = 0; redraw() })
      clearTimeout(t)
      t = window.setTimeout(follow, 300)
    })
    return () => { off?.(); cancelAnimationFrame(frame); clearTimeout(t) }
  }, [api, timeline, pinned, repos, repo, turnsById, onRepo, focus?.group, focus?.cwd])
  useEffect(() => {
    const ro = new ResizeObserver(() => setHeight(host.current?.clientHeight ?? 600))
    ro.observe(host.current!)
    return () => ro.disconnect()
  }, [])

  // ---- layout: chronological rows, or the canvas's time rows ----------------------------------
  const version = api.current?.view().version ?? 0
  const L = useMemo(() => {
    const cs = timeline ? (commits ?? []).filter(c => api.current?.timeY(c.ts) !== undefined) : commits ?? []
    const shas = new Set(cs.map(c => c.sha))
    const order = [...cs].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))
    const row = new Map(order.map((c, i) => [c.sha, i]))
    const ts = new Map(cs.map(c => [c.sha, c.ts]))
    const items = cs.map(c => ({ id: c.sha, parent: c.parents.find(p => shas.has(p)) ?? null, ts: c.ts }))
    const l = layout(items, {
      laneW: LANE, rowH: timeline ? GIT_ROW : CARD_H, gap: 0, colGap: LANE,
      rowOf: id => (timeline ? api.current?.timeRank(ts.get(id)!) : row.get(id)),
    })
    const merges: [string, string][] = []
    for (const c of cs) for (const p of c.parents.slice(1)) if (shas.has(p)) merges.push([p, c.sha])
    return { l, merges, byId: new Map(cs.map(c => [c.sha, c])) }
  }, [commits, timeline, version, api])           // eslint-disable-line react-hooks/exhaustive-deps

  const contentH = L.l.height
  useEffect(() => {                                // start at the newest commits (the bottom)
    if (!timeline && stuckToEnd.current) setOffset(Math.max(0, contentH - height + 70))
  }, [contentH, height, timeline])

  // screen y of a world y
  const v = api.current?.view()
  const top0 = host.current?.getBoundingClientRect().top ?? 0
  const sy = (y: number) => (timeline && v ? (y - v.y) * v.z + (v.top - top0) : y - offset + 58)
  const rowH = timeline && v ? Math.max(GIT_ROW * v.z, 8) : CARD_H
  // timeline: each commit level with its time; commits close in time are pushed apart to a row each
  const spread = new Map<string, number>()
  if (timeline) {
    const ys = [...L.l.placed.keys()].map(sha => ({ sha, y: api.current?.timeY(L.byId.get(sha)!.ts) ?? L.l.placed.get(sha)!.y })).sort((a, b) => a.y - b.y)
    let floor = -Infinity
    for (const { sha, y } of ys) { const z = Math.max(y, floor); spread.set(sha, z); floor = z + rowH / (v?.z || 1) }
  }
  const yOf = (sha: string) => (timeline ? spread.get(sha)! : L.l.placed.get(sha)!.y)

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) return
    if (timeline) { api.current?.panBy(0, e.deltaY); return }
    setOffset(o => {
      const n = Math.min(Math.max(0, contentH - height + 70), Math.max(0, o + e.deltaY))
      stuckToEnd.current = n >= contentH - height + 60
      return n
    })
  }

  // ---- draw the rows in view ------------------------------------------------------------------
  // (one column per root commit: many roots would push the rows out of the sidebar)
  const k = Math.min(1, GRAPH_MAX / (L.l.width || LANE))
  const graphW = (L.l.width || LANE) * k + PAD * 2
  const dots: React.ReactNode[] = [], rows: React.ReactNode[] = [], wires: React.ReactNode[] = []
  const inView = (y: number) => y > -60 && y < height + 60
  const cx = (sha: string) => PAD + (L.l.placed.get(sha)!.x + LANE / 2) * k
  const cy = (sha: string) => sy(yOf(sha)) + rowH / 2
  const wire = (a: string, b: string, cls: string) => {
    const ax = cx(a), ay = cy(a), bx = cx(b), by = cy(b)
    if (Math.max(ay, by) < -60 || Math.min(ay, by) > height + 60) return
    const d = ax === bx ? `M${ax},${ay}V${by}` : `M${ax},${ay}C${ax},${(ay + by) / 2} ${bx},${(ay + by) / 2} ${bx},${by}`
    wires.push(<path key={`${a}>${b}`} className={cls} d={d} />)
  }
  for (const w of L.l.wires) wire(w.from, w.to, 'gwire')
  for (const [a, b] of L.merges) wire(a, b, 'gwire merge')
  const showText = rowH >= 14
  for (const p of L.l.placed.values()) {
    const y = sy(yOf(p.id))
    if (!inView(y)) continue
    const c = L.byId.get(p.id)!, linked = c.turn ? turnsById.get(c.turn) : undefined
    dots.push(<circle key={p.id} cx={cx(p.id)} cy={y + rowH / 2} r={linked ? 4.5 : 3.5} className={`gdot${linked ? ' linked' : ''}${c.parents.length > 1 ? ' merge' : ''}`} />)
    if (!showText) continue
    const stats = <span className="gstats">
      {c.add > 0 && <span className="gadd">+{c.add}</span>}{c.del > 0 && <span className="gdel">−{c.del}</span>}
      {c.createdN > 0 && <span className="gnew" title={c.created.join('\n') + (c.createdN > c.created.length ? `\n… ${c.createdN - c.created.length} more` : '')}>
        new: {c.created.slice(0, 2).map(f => f.split('/').pop()).join(', ')}{c.createdN > 2 ? ` +${c.createdN - 2}` : ''}</span>}
    </span>
    rows.push(
      <div key={p.id} className={`grow${timeline ? '' : ' card2'}${selected === c.sha ? ' sel' : ''}${linked ? ' linked' : ''}`}
        style={{ top: y + (rowH - (timeline ? GIT_ROW : CARD_H)) / 2 + (timeline ? 0 : 2), left: graphW, height: timeline ? GIT_ROW : CARD_H - 4 }}
        onClick={() => onCommit(c.sha)} title={`${c.sha.slice(0, 10)} · ${c.author} · ${new Date(c.ts).toLocaleString()} · ${c.files} file(s)`}>
        <div className="gl1">
          {c.refs && c.refs.split(', ').filter(r => r && !r.startsWith('refs/stash')).slice(0, 2).map(r => <span key={r} className="gref">{r.replace('HEAD -> ', '')}</span>)}
          <span className="gsubj">{c.subject}</span>
          {timeline && stats}
          {linked && <button className="gchat" title={`made in “${groupTitle(linked.group)}”: ${linked.title}${c.how === 'subject' ? ' (matched by its message and time)' : ''}`}
            onClick={e => { e.stopPropagation(); onTurn(linked.id) }}>◆ {groupTitle(linked.group).slice(0, 28)}</button>}
        </div>
        {!timeline && <div className="gl2">{stats}<span className="gwhen">{new Date(c.ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></div>}
      </div>,
    )
  }

  const linkedCount = (commits ?? []).filter(c => c.turn).length
  return (
    <div ref={host} className={`gitbar${timeline ? ' tl' : ''}`} onWheel={onWheel}>
      <svg className="gsvg" width={1} height={1}>{wires}{dots}</svg>
      {rows}
      <div className="ghead">
        <select value={pinned ? repo ?? '' : ''} onChange={e => onRepo(e.target.value || null, !!e.target.value)}>
          <option value="">{repo && !pinned ? `Automatic · ${repos.find(r => r.root === repo)?.name ?? tilde(repo, home)}` : 'Automatic (the chat in view)'}</option>
          {repos.map(r => <option key={r.root} value={r.root}>{tilde(r.root, home)} · {r.groups.length} chats</option>)}
        </select>
        <button onClick={onClose} title="Hide git history">×</button>
        <div className="gstat">
          {error ? <span className="err-inline">{error}</span>
            : commits ? <>{commits.length} commits · {linkedCount} made in chats{timeline ? ` · ${L.l.placed.size} in this time span` : ''}</>
            : repo ? 'loading…' : repos.length ? 'no repository for the chat in view' : 'no sessions ran in a git repository'}
        </div>
      </div>
    </div>
  )
}

/** A commit's diff: its message, the file stat, then a section per file. */
export function DiffView({ text, sha, onClose }: { text: string | null; sha: string; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    addEventListener('keydown', k)
    return () => removeEventListener('keydown', k)
  }, [onClose])
  const parts = useMemo(() => {
    if (!text) return null
    const i = text.indexOf('\ndiff --git ')
    const head = i < 0 ? text : text.slice(0, i)
    const files = i < 0 ? [] : text.slice(i + 1).split(/\n(?=diff --git )/)
    return { head, files }
  }, [text])
  return (
    <div className="diffview">
      <div className="diff-bar"><b>{sha.slice(0, 10)}</b><span className="diff-hint">Esc to close</span><button onClick={onClose}>×</button></div>
      <div className="diff-scroll">
        {!parts ? <div className="loading">loading…</div> : <>
          <pre className="diff-head">{parts.head}</pre>
          {parts.files.map((f, k) => {
            const name = f.match(/^diff --git a\/(.*?) b\//)?.[1] ?? `file ${k + 1}`
            return (
              <details key={k} className="diff-file" open={parts.files.length <= 12}>
                <summary>{name}</summary>
                <pre>{f.split('\n').slice(1).map((l, j) => (
                  <div key={j} className={l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}>{l || ' '}</div>
                ))}</pre>
              </details>
            )
          })}
        </>}
      </div>
    </div>
  )
}
