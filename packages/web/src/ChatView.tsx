// Entering a node (SPEC §5): the chat is the node tree zoomed all the way in. One column of turn
// bubbles over the canvas background, the spine on its left (as on the canvas) with a dot at each
// bubble's center, and a wire off the spine wherever the conversation branches or starts another
// agent. On the right, a prompt rail: the whole linear chat as small cards, centred on the turn on
// screen. Entering zooms the canvas into the card until it is the column; leaving (click the
// background, pinch out, Esc, ✕) zooms back out from the turn on screen.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { blobUrl, getPath, modelBadge, runEvents, sendPrompt, when, type PathNode, type Turn } from './api.ts'
import { Composer } from './Composer.tsx'
import { drafts, useDrafts } from './drafts.ts'
import type { Block } from '../../core/src/types.ts'
import { oneLine } from '../../core/src/turns.ts'
import { Md } from './md.tsx'
import { CARD_W, SPAWN_TITLE, VisualView, type OpenOpts } from './Canvas.tsx'
import type { Settings } from './settings.ts'

interface Props {
  turn: Turn
  focus?: string
  from?: DOMRect
  mode: 'full' | 'half'
  title?: string | null
  turnsById: Map<string, Turn>
  kids: Map<string, Turn[]>
  settings: Settings
  onOpen: (t: Turn, o: OpenOpts) => void
  /** Zoom the canvas in to (or out from) a turn's card; `frame` gets the card's rect as it goes. */
  zoomCanvas: (turnId: string, dir: 'in' | 'out', zColumn: number, frame: (r: DOMRect, e: number) => void) => Promise<boolean>
  onLeave: () => void
  onClosed: () => void
  /** A prompt sent from here finished: the turn its session now ends at. */
  onSent: (turnId: string) => void
}

/** A prompt on its way: what was sent, and the reply as it streams in. */
interface Pending { after: number; prompt: string; model: string; out: string[]; tools: string[]; error?: string; done?: boolean }
const modelOf = (b: { nodes: PathNode[] }) => b.nodes.findLast(n => n.actor?.model && n.actor.model !== '<synthetic>')?.actor?.model

interface Bubble { key: string; turn?: Turn; nodes: PathNode[] }
const lerp = (a: DOMRect, b: DOMRect, e: number) =>
  new DOMRect(a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e, a.width + (b.width - a.width) * e, a.height + (b.height - a.height) * e)

export function ChatView({ turn, focus, from, mode, title, turnsById, kids, settings, onOpen, zoomCanvas, onLeave, onClosed, onSent }: Props) {
  const [nodes, setNodes] = useState<PathNode[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const animated = !!from && mode === 'full'
  const [phase, setPhase] = useState<'enter' | 'open' | 'exit'>(animated ? 'enter' : 'open')
  const [ghost, setGhost] = useState<DOMRect | null>(animated ? from! : null)
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const col = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    setError(null)
    getPath(turn.tree, turn.last).then(n => live && setNodes(n), e => live && setError((e as Error).message ?? String(e)))
    return () => { live = false }
  }, [turn.tree, turn.last, attempt])

  // ---- bubbles: one per turn; shown from the compaction above the target unless expanded --------
  const bubbles = useMemo(() => {
    const out: Bubble[] = []
    for (const n of nodes ?? []) {
      const t = turnsById.get(`${turn.group}/${n.id}`)
      if (t || !out.length) out.push({ key: n.id, turn: t, nodes: [n] })
      else out.at(-1)!.nodes.push(n)
    }
    return out
  }, [nodes, turnsById, turn.group])
  const target = focus ?? turn.first
  const targetIdx = Math.max(0, bubbles.findIndex(b => b.nodes.some(n => n.id === target)))
  const compactBefore = (i: number) => { for (let j = Math.min(i, bubbles.length - 1); j > 0; j--) if (bubbles[j].turn?.kind === 'compact') return j; return 0 }
  const [start, setStart] = useState<number | null>(null)
  const first = settings.expandCompacted ? 0 : start ?? compactBefore(targetIdx)
  // sending from an earlier turn: the turns below it go (animated), the new branch grows in their place
  const [pending, setPending] = useState<Pending | null>(null)
  const [cut, setCut] = useState<number | null>(null)
  const shown = useMemo(() => bubbles.slice(first, cut === null ? undefined : cut + 1), [bubbles, first, cut])
  const allDrafts = useDrafts()
  const [opened, setOpened] = useState<Set<string>>(new Set())      // "branch here" composers opened (maybe still empty)
  const lastIdx = bubbles.length - 1
  const stopRun = useRef<(() => void) | null>(null)
  useEffect(() => () => stopRun.current?.(), [])
  const send = async (i: number, text: string, model: string, branch: boolean) => {
    const b = bubbles[i], node = b.nodes.at(-1)!, key = b.turn?.id ?? b.key
    setPending({ after: i, prompt: text, model, out: [], tools: [] })
    try {
      const run = await sendPrompt({ tree: node.tree, node: node.id, text, model, branch })
      drafts.remove(key)
      setOpened(o => { const n = new Set(o); n.delete(key); return n })
      if (i < lastIdx) setTimeout(() => setCut(i), 380)            // after the leaving animation
      requestAnimationFrame(() => { const s = scroller.current; if (s) s.scrollTo({ top: s.scrollHeight, behavior: 'smooth' }) })
      stopRun.current = runEvents(run, e => {
        if (e.type === 'pt_text') {                  // a local model: the reply so far
          setPending(p => p && { ...p, out: [e.text] })
        } else if (e.type === 'assistant') {
          const c = e.message?.content ?? []
          const txt = c.filter((x: any) => x.type === 'text').map((x: any) => x.text).join('\n\n')
          const tools = c.filter((x: any) => x.type === 'tool_use').map((x: any) => x.name)
          setPending(p => p && { ...p, out: txt ? [...p.out, txt] : p.out, tools: [...p.tools, ...tools] })
        } else if (e.type === 'result' && e.is_error) {
          setPending(p => p && { ...p, error: String(e.result ?? 'the agent reported an error') })
        } else if (e.type === 'pt_done') {
          setPending(p => p && { ...p, done: true, error: e.error ?? p.error })
          if (e.turn && !e.error) onSent(e.turn)
        }
      })
    } catch (e) {
      setPending(p => p && { ...p, error: (e as Error).message, done: true })
    }
  }

  // scroll the target near the top once the path is in
  const pendingJump = useRef<number | null>(null)
  const scrollTo = (el: HTMLElement, margin: number) => {
    const s = scroller.current!
    s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top - margin
  }
  useLayoutEffect(() => {
    if (!nodes) return
    const el = content.current?.querySelector(`[data-node="${target}"]`) as HTMLElement | null
    const b = el?.closest('.bubble') as HTMLElement | null
    if (b) scrollTo((el!.closest('details') ? b : el!), 90)
  }, [nodes, target]) // eslint-disable-line react-hooks/exhaustive-deps
  const jumpTo = (i: number) => {
    i = Math.max(0, Math.min(bubbles.length - 1, i))
    if (i < first) { pendingJump.current = i; setStart(compactBefore(i)); return }
    const el = content.current?.querySelector(`.bubble[data-index="${i}"]`) as HTMLElement | null
    if (el) scrollTo(el, 70)
  }
  useLayoutEffect(() => {
    if (pendingJump.current === null) return
    const i = pendingJump.current
    pendingJump.current = null
    const el = content.current?.querySelector(`.bubble[data-index="${i}"]`) as HTMLElement | null
    if (el) scrollTo(el, 70)
  }, [first])                                       // eslint-disable-line react-hooks/exhaustive-deps

  // ---- lazy: bubbles far from the screen render as plain text (cheap, and still found by ⌘F) ------
  const [live, setLive] = useState<Set<string>>(new Set())
  useEffect(() => {
    const s = scroller.current, c = content.current
    if (!s || !c) return
    const io = new IntersectionObserver(es => {
      const add = es.filter(e => e.isIntersecting).map(e => (e.target as HTMLElement).dataset.key!)
      if (add.length) setLive(prev => { const n = new Set(prev); add.forEach(k => n.add(k)); return n })
    }, { root: s, rootMargin: '1600px 0px' })
    c.querySelectorAll('.bubble').forEach(b => io.observe(b))
    return () => io.disconnect()
  }, [shown])

  // ---- the turn on screen (for the rail and for leaving) ----------------------------------------
  const [cur, setCur] = useState({ i: targetIdx, f: 0 })
  useEffect(() => {
    const s = scroller.current
    if (!s) return
    let frame = 0
    const measure = () => {
      frame = 0
      const line = s.getBoundingClientRect().top + s.clientHeight * 0.35
      const els = [...s.querySelectorAll<HTMLElement>('.bubble')]
      for (const el of els) {
        const r = el.getBoundingClientRect()
        if (r.bottom >= line || el === els.at(-1)) {
          const i = Number(el.dataset.index), f = Math.max(0, Math.min(1, (line - r.top) / Math.max(1, r.height + 18)))
          setCur(c => (c.i === i && Math.abs(c.f - f) < 0.01 ? c : { i, f }))
          return
        }
      }
    }
    const on = () => { if (!frame) frame = requestAnimationFrame(measure) }
    s.addEventListener('scroll', on, { passive: true })
    on()
    return () => { s.removeEventListener('scroll', on); cancelAnimationFrame(frame) }
  }, [shown])

  // ---- zoom in from the card ----------------------------------------------------------------------
  const colRect = () => {
    const r = col.current?.getBoundingClientRect() ?? new DOMRect(innerWidth / 2 - 400, 0, 800, innerHeight)
    const top = Math.max(root.current?.getBoundingClientRect().top ?? 0, 0) + 56
    return new DOMRect(r.left, top, r.width, innerHeight - top - 16)
  }
  useEffect(() => {
    if (phase !== 'enter') return
    const to = colRect()
    zoomCanvas(turn.id, 'in', to.width / CARD_W, (r, e) => setGhost(lerp(r, to, e))).then(() => { setPhase('open'); setGhost(null) })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- leave: zoom out from the turn on screen ------------------------------------------------------
  const leaving = useRef(false)
  const exit = () => {
    if (leaving.current) return
    leaving.current = true
    if (mode === 'half') { onLeave(); return onClosed() }
    const c = colRect()
    const id = bubbles[cur.i]?.turn?.id ?? turn.id
    setGhost(c); setPhase('exit')
    zoomCanvas(id, 'out', c.width / CARD_W, (r, e) => setGhost(lerp(c, r, e))).then(ok => { if (!ok) onLeave(); onClosed() })
  }
  const exitRef = useRef(exit); exitRef.current = exit

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement)?.closest?.('input, textarea, .cm-editor, select')) exitRef.current() }
    addEventListener('keydown', onKey)
    // pinch out (ctrl-wheel) leaves; the browser must never zoom the page
    const el = root.current!
    let out = 0, t = 0
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      const now = performance.now()
      if (now - t > 300) out = 0
      t = now
      out = Math.max(0, out + e.deltaY * (e.deltaMode ? 16 : 1))
      if (out > 70) exitRef.current()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => { removeEventListener('keydown', onKey); el.removeEventListener('wheel', onWheel) }
  }, [])

  // clicking the background (not a bubble, label or the rail, and not the end of a text selection) leaves
  const down = useRef<{ x: number; y: number } | null>(null)
  const onBackgroundClick = (e: React.MouseEvent) => {
    const d = down.current
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return
    if ((e.target as HTMLElement).closest('.bubble, .chat-bar, .blabel, .rail, button, a, .err, .loading, .composer, .pending')) return
    if (getSelection()?.toString()) return
    exit()
  }

  // ---- spine and branch wires (measured from the bubbles) -------------------------------------------
  const [marks, setMarks] = useState<{ id?: string; cy: number; left: number; hue: string }[]>([])
  useLayoutEffect(() => {
    const c = content.current
    if (!c) return
    const measure = () => {
      const o = c.getBoundingClientRect()
      const next = [...c.querySelectorAll<HTMLElement>('.bubble')].map(b => {
        const r = b.getBoundingClientRect()
        return { id: b.dataset.turn, cy: Math.round(r.top - o.top + r.height / 2), left: Math.round(r.left - o.left), hue: b.dataset.hue ?? 'other' }
      })
      setMarks(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(c)
    return () => ro.disconnect()
  }, [shown])

  const onPath = new Set(shown.map(b => b.turn?.id))
  const spineX = (marks[0]?.left ?? 0) - 26
  const wires: React.ReactNode[] = [], labels: React.ReactNode[] = []
  if (marks.length) {
    wires.push(<path key="spine" className="spine" d={`M${spineX},${marks[0].cy}V${marks.at(-1)!.cy}`} />)
    marks.forEach((m, i) => {
      wires.push(<circle key={`d${i}`} className={`dot ${m.hue}`} cx={spineX} cy={m.cy} r={6} />)
      const branches = (m.id ? kids.get(m.id) ?? [] : []).filter(k => !onPath.has(k.id) && (settings.subagents || !k.spawn))
      branches.forEach((k, j) => {
        const ly = m.cy + 26 + j * 36, lx = spineX - 60
        wires.push(<path key={`w${k.id}`} className={`wire${k.spawn ? ' spawn' : ' branch'}`}
          d={`M${spineX},${m.cy}C${spineX - 40},${m.cy} ${spineX - 30},${ly} ${lx},${ly}`} />)
        labels.push(
          <button key={`b${k.id}`} className={`blabel${k.spawn ? ' spawn' : ''}`} style={{ left: lx, top: ly - 14 }}
            title={k.spawn ? SPAWN_TITLE[k.spawn] : 'a branch from this turn: open it'} onClick={() => onOpen(k, { mode, focus: k.first })}>
            {k.title.slice(0, 70) || '(empty)'}<span className="glyph">{k.spawn ? '↲' : '⑂'}</span>
          </button>)
      })
    })
  }

  const ghostStyle = ghost && { left: ghost.left, top: ghost.top, width: ghost.width, height: ghost.height }
  return (
    <div ref={root} className={`chatview ${mode} phase-${phase}`}
      onPointerDown={e => { down.current = { x: e.clientX, y: e.clientY } }} onClick={onBackgroundClick}>
      {ghostStyle && <div className="ghost" style={ghostStyle} />}
      <div ref={scroller} className="chat-scroll">
        <div ref={content} className="chat-content">
          <div ref={col} className="chat-col">
            <div className="chat-bar">
              <span className="chat-title">{title ?? turn.title}</span>
              {mode === 'full'
                ? <button title="Open beside the canvas" onClick={() => onOpen(turn, { mode: 'half' })}>◧</button>
                : <button title="Full screen" onClick={() => onOpen(turn, { mode: 'full' })}>⤢</button>}
              <button title="Back to the tree (Esc, pinch out, or click the background)" onClick={exit}>✕</button>
            </div>
            {error && <div className="err">{error} <button onClick={() => setAttempt(a => a + 1)}>Retry</button></div>}
            {!nodes && !error && <div className="loading">loading…</div>}
            {shown.map((b, k) => {
              const i = first + k
              const fold: 'folded' | 'expanded' | undefined = b.turn?.kind === 'compact' && i > 0 && !settings.expandCompacted
                ? (i === first ? 'folded' : 'expanded') : undefined
              const key = b.turn?.id ?? b.key
              const midDraft = i < lastIdx && !pending && (opened.has(key) || !!allDrafts[key])
              return (
                <Fragment key={b.key}>
                  <TurnBubble b={b} index={i} current={i === targetIdx} focus={target} live={live.has(b.key)}
                    leaving={!!pending && i > pending.after && cut === null}
                    fold={fold} onFold={() => setStart(fold === 'folded' ? compactBefore(i - 1) : i)}
                    onBranch={i < lastIdx && !pending ? () => setOpened(o => new Set(o).add(key)) : undefined} />
                  {midDraft && <div className="composer-slot mid">
                    <Composer draftKey={key} defaultModel={modelOf(b)} atEnd={false} dismissable autoFocus={opened.has(key)}
                      onSend={(t, m, br) => send(i, t, m, br)}
                      onDismiss={() => setOpened(o => { const n = new Set(o); n.delete(key); return n })} />
                  </div>}
                </Fragment>
              )
            })}
            {pending && <div className="pending">
              <div className="bubble sent"><div className="bubble-head"><span className="ts">you · {pending.model.replace(/^claude-/, '')}</span></div>
                <div className="msg user"><Md text={pending.prompt} /></div></div>
              <div className="bubble reply">
                {pending.tools.length > 0 && <div className="steps-live">⚒ {pending.tools.length} steps: {[...new Set(pending.tools)].join(', ')}</div>}
                {pending.out.map((o, k) => <div key={k} className="msg assistant"><Md text={o} /></div>)}
                {pending.error ? <div className="err">{pending.error}</div>
                  : !pending.done ? <div className="typing"><span /><span /><span /></div> : null}
              </div>
            </div>}
            {nodes && !pending && bubbles.length > 0 && <div className="composer-slot end">
              <Composer draftKey={bubbles[lastIdx].turn?.id ?? bubbles[lastIdx].key} defaultModel={modelOf(bubbles[lastIdx])} atEnd
                onSend={(t, m, br) => send(lastIdx, t, m, br)} />
            </div>}
          </div>
          <svg className="chat-wires" width={1} height={1}>{wires}</svg>
          {labels}
        </div>
      </div>
      {mode === 'full' && bubbles.length > 0 && <Rail bubbles={bubbles} cur={cur} first={first} onJump={jumpTo} />}
    </div>
  )
}

/** The prompt rail: every turn of this chat (compacted ones too) as a small card, centred on the turn
 *  on screen. A wheel over it steps turn by turn, faster as you scroll faster; a click jumps there. */
function Rail({ bubbles, cur, first, onJump }: { bubbles: Bubble[]; cur: { i: number; f: number }; first: number; onJump: (i: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [shift, setShift] = useState(0)
  useLayoutEffect(() => {
    const b = box.current, l = list.current
    if (!b || !l) return
    const items = l.children as HTMLCollectionOf<HTMLElement>
    const a = items[cur.i], n = items[cur.i + 1]
    if (!a) return
    const c = a.offsetTop + a.offsetHeight / 2 + (n ? (n.offsetTop - a.offsetTop) * cur.f : 0)
    const H = b.clientHeight, LH = l.scrollHeight
    setShift(LH <= H ? 0 : Math.max(H - LH - 12, Math.min(0, H / 2 - c)))
  }, [cur, bubbles])
  const acc = useRef(0)
  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) return
    acc.current += e.deltaY * (e.deltaMode ? 16 : 1)
    const n = Math.trunc(acc.current / 28)
    if (!n) return
    acc.current -= n * 28
    // fast wheels step from where the last step went, not from the scroll that has yet to catch up
    const now = performance.now(), base = now - aim.current.t < 500 ? aim.current.i : cur.i
    const i = Math.max(0, Math.min(bubbles.length - 1, base + n))
    aim.current = { i, t: now }
    onJump(i)
  }
  const aim = useRef({ i: 0, t: 0 })
  return (
    <div ref={box} className="rail" onWheel={onWheel}>
      <div ref={list} className="rail-list" style={{ transform: `translateY(${shift}px)` }}>
        {bubbles.map((b, i) => {
          const t = b.turn
          const hue = modelBadge(b.nodes.find(n => n.actor?.model && n.actor.model !== '<synthetic>')?.actor?.model)?.hue ?? 'other'
          const vis = t?.visuals ?? []
          return (
            <div key={b.key} className={`ritem${i === cur.i ? ' cur' : ''}${t?.kind === 'compact' ? ' compact' : ''}${i < first ? ' folded' : ''}`}
              onClick={() => { aim.current = { i, t: performance.now() }; onJump(i) }} title={t?.title}>
              <span className={`rdot ${hue}`} />
              <span className="rtitle">{t?.kind === 'compact' ? 'context compacted' : t?.title || oneLine(b.nodes[0].content.map(x => (x.t === 'text' ? x.md : '')).join(' '), 120) || '…'}</span>
              {vis.length > 0 && <span className="rthumbs">{vis.slice(0, 2).map((v, k) => v.k === 'image'
                ? <img key={k} src={blobUrl(v.blob, v.mime)} alt="" loading="lazy" />
                : <span key={k} className="rtile">{v.k === 'md' ? '📄' : v.k === 'widget' ? '◳' : v.k === 'eq' ? '∑' : '📎'}</span>)}</span>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const MSG = <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
  <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" /></svg>

function TurnBubble({ b, index, current, focus, live, leaving, fold, onFold, onBranch }: {
  b: Bubble; index: number; current: boolean; focus: string; live: boolean; leaving: boolean; fold?: 'folded' | 'expanded'; onFold: () => void
  onBranch?: () => void
}) {
  const t = b.turn
  const model = b.nodes.find(n => n.actor?.model && n.actor.model !== '<synthetic>')?.actor?.model
  const badge = modelBadge(model)
  const items = group(b.nodes)
  return (
    <div className={`bubble${current ? ' current' : ''}${t?.kind === 'compact' ? ' compact' : ''}${leaving ? ' leaving' : ''}`}
      data-turn={t?.id} data-hue={badge?.hue} data-key={b.key} data-index={index}>
      <div className="bubble-head">
        {badge && <span className={`badge ${badge.hue}`}>{badge.label}</span>}
        {t?.spawn && <span className="spawned">{SPAWN_TITLE[t.spawn]}</span>}
        {fold && <button className="foldin" onClick={onFold}>{fold === 'folded' ? '⊕ expand earlier context' : '⊖ collapse earlier context'}</button>}
        <span className="ts">{when(b.nodes[0].ts)}</span>
      </div>
      {items.map(it => it.type === 'steps'
        ? <Steps key={it.nodes[0].id} nodes={it.nodes} open={it.nodes.some(n => n.id === focus)} live={live} />
        : <Message key={it.node.id} node={it.node} live={live} />)}
      {onBranch && <button className="branch-here" title="branch here" onClick={e => { e.stopPropagation(); onBranch() }}>{MSG}</button>}
    </div>
  )
}

type Item = { type: 'msg'; node: PathNode } | { type: 'steps'; nodes: PathNode[] }

/** Runs of tool calls, tool results, thinking-only and meta nodes fold into one "steps" item,
 *  except nodes with rich output (images, widgets), which show. */
function group(nodes: PathNode[]): Item[] {
  const out: Item[] = []
  const rich = (n: PathNode) => n.content.some(b => b.t === 'image' || (b.t === 'tool_use' && /show_widget$/.test(b.name))
    || (b.t === 'tool_result' && b.content.some(c => c.t === 'image')))
  const isStep = (n: PathNode) => !rich(n) && (n.kind === 'tool_call' || n.kind === 'tool_result' || !!n.meta?.is_meta
    || (n.content.length > 0 && n.content.every(b => b.t === 'thinking')))
  for (const n of nodes) {
    if (isStep(n)) {
      const last = out.at(-1)
      if (last?.type === 'steps') last.nodes.push(n)
      else out.push({ type: 'steps', nodes: [n] })
    } else out.push({ type: 'msg', node: n })
  }
  return out
}

function Message({ node, live }: { node: PathNode; live: boolean }) {
  if (node.kind === 'note') return <div className="divider" data-node={node.id}><span>context compacted · {when(node.ts)}</span></div>
  if (node.meta?.compact_summary) {
    return <details className="summary" data-node={node.id}><summary>summary of the earlier conversation</summary><Blocks blocks={node.content} node={node} live={live} /></details>
  }
  return <div className={`msg ${node.role}`} data-node={node.id}><Blocks blocks={node.content} node={node} live={live} /></div>
}

function Steps({ nodes, open, live }: { nodes: PathNode[]; open: boolean; live: boolean }) {
  const names: string[] = []
  for (const n of nodes) for (const b of n.content) if (b.t === 'tool_use') names.push(b.name)
  const counts = [...names.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())]
  const label = names.length ? counts.map(([k, v]) => (v > 1 ? `${k} ×${v}` : k)).join(', ') : 'thinking'
  return (
    <details className="steps" open={open} data-node={nodes[0].id}>
      <summary>⚒ {names.length || nodes.length} {names.length === 1 ? 'step' : 'steps'}: {label}</summary>
      {nodes.map(n => <div key={n.id} className="step" data-node={n.id}><Blocks blocks={n.content} node={n} live={live} /></div>)}
    </details>
  )
}

function Blocks({ blocks, node, live }: { blocks: Block[]; node: PathNode; live: boolean }) {
  return <>{blocks.map((b, i) => <BlockView key={i} b={b} i={i} node={node} live={live} />)}</>
}

const stripReminders = (s: string) => s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()

function BlockView({ b, i, node, live }: { b: Block; i: number; node: PathNode; live: boolean }) {
  switch (b.t) {
    case 'text': return live ? <Md text={b.md} /> : <div className="plain">{stripReminders(b.md)}</div>
    case 'image': return <VisualView v={{ k: 'image', node: node.id, blob: b.blob, mime: b.mime }} tree="" />
    case 'code': return <pre className="code"><code>{b.src}</code></pre>
    case 'thinking': return b.text ? <details className="think"><summary>thinking</summary><div className="pre">{b.text}</div></details> : <div className="think">thinking (redacted)</div>
    case 'tool_use': {
      const input = b.input as Record<string, unknown> | null
      if (/show_widget$/.test(b.name) && input && typeof input.widget_code === 'string') {
        return <div className="vbox"><VisualView v={{ k: 'widget', node: node.id, i, title: String(input.title ?? 'widget') }} tree={node.tree} live={live} /></div>
      }
      const s = typeof b.input === 'string' ? b.input : JSON.stringify(b.input, null, 2)
      return <details className="tool"><summary>→ <b>{b.name}</b> {oneLine(s, 110)}</summary><pre>{s}</pre></details>
    }
    case 'tool_result': {
      const text = b.content.map(c => (c.t === 'text' ? c.md : '')).join('\n')
      const imgs = b.content.filter(c => c.t === 'image')
      return (
        <>
          <details className={`tool result${b.is_error ? ' error' : ''}`}>
            <summary>← {b.is_error ? 'error: ' : ''}{oneLine(text, 110) || (imgs.length ? `${imgs.length} image(s)` : '(empty)')}</summary>
            <pre>{text}</pre>
          </details>
          {imgs.map((c, k) => <BlockView key={k} b={c} i={k} node={node} live={live} />)}
        </>
      )
    }
    case 'file': return <a className="file" href={`/api/blob/${b.blob}`} download={b.name}>📎 {b.name}</a>
  }
  return null
}
