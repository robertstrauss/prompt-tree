// Work: the columns on the canvas ("Active"), at the top of the file list by kind, each with how it stands. Chats and
// shells (what runs) get a circle: idle (hollow), running (turning), a new message not yet looked at (filled).
// Running is a turn going in this server, or an agent writing its session elsewhere (a terminal) now;
// polled every 3 s, and read again when the store changes. Seen: when the column is opened or picked.
// (A notebook's kernel, once there is one, reports through the same three.)
import { useEffect, useMemo, useState } from 'react'
import { AgentIcon } from './agentIcons.tsx'
import { ItemRow } from './ItemMenu.tsx'
import { onStoreChange } from './api.ts'
import type { GraphTree, GraphTurn } from '../../core/src/forest.ts'
import type { ForkNode, forkForest } from './forks.ts'
import { ForkRows } from './ListSidebar.tsx'

export type ColState = 'idle' | 'running' | 'new'
const SEEN = 'pt.seen'
const readSeen = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(SEEN) ?? '{}') } catch { return {} } }

export function OnScreen({ groups, items, trees, turns, openGroup, onOpen, forest, openNode, on }: {
  groups: string[]; items: { group: string; title: string }[]; trees: GraphTree[]; turns: GraphTurn[]; openGroup?: string; onOpen: (group: string) => void
  /** a chat's forks, unfolded under its row (as in the list below) */
  forest?: ReturnType<typeof forkForest>; openNode?: (n: ForkNode) => void; on?: (n: ForkNode) => boolean
}) {
  const byId = useMemo(() => new Map(trees.map(t => [t.id, t])), [trees])
  // each group's newest turn time, and its first turn's title (a chat without a title of its own)
  const { last, first } = useMemo(() => {
    const last = new Map<string, string>(), first = new Map<string, GraphTurn>()
    for (const x of turns) {
      if ((last.get(x.group) ?? '') < x.last_ts) last.set(x.group, x.last_ts)
      const f = first.get(x.group); if (!f || x.ts < f.ts) first.set(x.group, x)
    }
    return { last, first }
  }, [turns])
  const live = (t?: GraphTree) => !!t && !t.doc && t.mode !== 'editor'
  const [running, setRunning] = useState<Set<string>>(new Set())
  const [seen, setSeen] = useState(readSeen)
  const ask = useMemo(() => groups.flatMap(gr => { const t = byId.get(gr); return live(t) ? [gr, ...(t!.merged ?? [])] : [] }), [groups, byId])
  useEffect(() => {
    if (!ask.length) { setRunning(new Set()); return }
    const groupOf = new Map<string, string>()
    for (const gr of groups) { groupOf.set(gr, gr); for (const m of byId.get(gr)?.merged ?? []) groupOf.set(m, gr) }
    let gone = false
    const poll = () => fetch(`/api/activity?trees=${encodeURIComponent(ask.join(','))}`).then(r => r.json()).then((r: { running: string[] }) => {
      if (gone) return
      const s = new Set(r.running.map(id => groupOf.get(id)).filter((x): x is string => !!x))
      setRunning(old => (old.size === s.size && [...s].every(x => old.has(x)) ? old : s))
    }, () => {})
    poll()
    const iv = setInterval(() => { if (document.visibilityState === 'visible') poll() }, 3000)
    const off = onStoreChange(() => poll())
    return () => { gone = true; clearInterval(iv); off() }
  }, [ask.join(','), groups, byId])  // eslint-disable-line react-hooks/exhaustive-deps
  // seen: the open column, as it changes; a column first met counts as seen as it is
  useEffect(() => {
    setSeen(old => {
      let n = old
      for (const gr of groups) {
        const l = last.get(gr) ?? ''
        if (!(gr in n) || (gr === openGroup && n[gr] < l)) n = { ...n, [gr]: l }
      }
      if (n !== old) localStorage.setItem(SEEN, JSON.stringify(n))
      return n
    })
  }, [groups, openGroup, last])
  const state = (gr: string): ColState | undefined =>
    !live(byId.get(gr)) ? undefined : running.has(gr) ? 'running' : (last.get(gr) ?? '') > (seen[gr] ?? '') ? 'new' : 'idle'
  const pick = (gr: string) => {
    setSeen(old => { const n = { ...old, [gr]: last.get(gr) ?? '' }; localStorage.setItem(SEEN, JSON.stringify(n)); return n })
    onOpen(gr)
  }
  if (!groups.length) return null
  // by kind: chats (and shells), documents, scripts and other files
  const kind = (t?: GraphTree) => (!t?.doc ? 'Chats' : t.docKind === 'code' ? 'Scripts and files' : 'Documents')
  const sections = (['Chats', 'Documents', 'Scripts and files'] as const).map(k => [k, groups.filter(gr => kind(byId.get(gr)) === k)] as const).filter(([, gs]) => gs.length)
  return (
    <div className="onscreen">
      <div className="oshead">Active</div>
      {sections.map(([k, gs]) => <div key={k} className="ossec">
        {sections.length > 1 && <div className="ossub">{k}</div>}
        {gs.map(gr => {
          const t = byId.get(gr), st = state(gr)
          const title = t?.title ?? first.get(gr)?.title ?? items.find(x => x.group === gr)?.title ?? 'untitled'   // (a new chat not sent yet: its draft's text)
          const fn = forest?.of.get(gr)
          // a chat with forks: its row with the fold arrow, its forks under it (the row itself focuses the column)
          if (fn && fn.kids.length && openNode && on) return (
            <ForkRows key={gr} n={fn} depth={0} className="lrow osrow" openNode={n => (n.root ? pick(gr) : openNode(n))}
              on={n => (n.root ? gr === openGroup && on(n) : on(n))}
              row={x => <span className="lt"><AgentIcon t={x.t} /><span className="ostitle">{x.root ? title : x.title}</span>{x.root && st && <i className={`cstate ${st}`} />}</span>} />
          )
          return (
            <ItemRow key={gr} it={{ key: `a:${gr}`, label: title, target: { tree: gr }, ...(t?.doc ? {} : { chat: { adapter: t?.adapter, archived: t?.archived } }) }}>
              <button className={`lrow osrow${gr === openGroup ? ' on' : ''}`} onClick={() => pick(gr)}
                title={`${title}${st ? ` · ${st === 'running' ? (t?.mode === 'shell' ? 'a command is running' : 'working') : st === 'new' ? 'a new message' : 'idle'}` : ''} · click: focus`}>
                <span className="lt">{t ? <AgentIcon t={t} /> : null}<span className="ostitle">{title}</span>{st && <i className={`cstate ${st}`} />}</span>
              </button>
            </ItemRow>
          )
        })}
      </div>)}
    </div>
  )
}
