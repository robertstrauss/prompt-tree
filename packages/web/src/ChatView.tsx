// Entering a node (SPEC §5): the chat is the node tree zoomed all the way in. One column of turn
// bubbles over the canvas background, the spine on its left (as on the canvas) with a dot at each
// bubble's center, and a wire off the spine wherever the conversation branches or starts another
// agent. On the right, a prompt rail: the whole linear chat as small cards, centred on the turn on
// screen. Entering zooms the canvas into the card until it is the column; leaving (click the
// background, pinch out, Esc, ✕) zooms back out from the turn on screen.
import { createPortal } from 'react-dom'
import { Fragment, createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { group, renderTool, runCalls, type Item } from './grouping.ts'
import { cachedPrompt, blobUrl, deleteNode, stopRun, forgetPaths, getGraph, getPath, insertNode, modelBadge, newChat, makeDir, runEvents, sendPrompt, setSticky, when, type PathNode, type Turn, reveal as revealFile, setTitle, rewriteNode } from './api.ts'
import { Composer, EDITOR, SHELL } from './Composer.tsx'
import { Ansi, ShellPrompt } from './ansi.tsx'
import { drafts, useDrafts } from './drafts.ts'
import type { Block } from '../../core/src/types.ts'
import { oneLine, pageOf, seedInfo, splitSeed, stickyQuote } from '../../core/src/turns.ts'
import { Md, Tagged } from './md.tsx'
import { LiveView, liveInit, liveStep, liveText, type Live } from './live.tsx'
import { EditCtx, RunCtx, Src, imageFormat, type EditOpen } from './Source.tsx'
import { InlineEdit } from './InlineEdit.tsx'
import * as keys from './keys.ts'
import { StickyNote, anchorY, highlight, stickyQuotes, type NoteKind } from './Sticky.tsx'
import { PageFrame } from './PageFrame.tsx'
import { CARD_W, REVEAL, Preview, SPAWN_TITLE, VisualView, type CanvasApi, type OpenOpts } from './Canvas.tsx'
import { visualKind, type Settings } from './settings.ts'
import { PdfNav, PdfPage } from './pdf.tsx'
import { CardCopy, pageMarkdown } from './CardCopy.tsx'
import { ScriptEditor } from './codelang.tsx'
import { createEditor } from './editor.ts'

/** The width a minimap visual gets (the rail, less its line and padding). */
const RAIL_VIS_W = 244
/** Full screen: the column's narrowest (pinching out further leaves), the gutter left of it for the spine. */
const MIN_COL = 380, GUTTER = 56
const NOTE_W = 300, NOTE_GAP = 30      // a sticky note's width (styles.css .sticky) and its gap from the column
/** Pinching out past the smallest column: this much more (in wheel delta) leaves for the tree. */
const ESCAPE = 16
const ZOOM_KEY = 'pt.chatZoom'
/** Prompts written while a turn ran: handed to the chat as it reopens at the turn that ran, which sends
 *  them one after another. By the turn they follow. */
interface Queued { text: string; models: string[]; branch: boolean }
const handoff = new Map<string, Queued[]>()
/** Where a column `V` wide sits when nothing calls for panning: centred in the view, at every zoom (one
 *  rule, so zooming never makes it jump; the minimap goes over it where they meet). `extra`/`railW` are
 *  unused, kept for the callers' shape. */
function centred(V: number, _extra: number, W: number, _railW: number) {
  return clampLeft((W - V) / 2, V, W)
}
/** The column's left edge: centred while all that is shown (the text, and notes in view) fits between the
 *  screen's left edge and the minimap; else wherever it was put, but only as far as brings one edge in
 *  (the left inside the screen, or the right clear of the minimap). */
function placeLeft(left: number | null, V: number, extra: number, notes: boolean, W: number, railW: number) {
  // (the minimap goes over the column where they meet; it is no reason to move it off centre)
  const span = V + (notes ? extra : 0), lo = 16, hi = W - 16
  const c = centred(V, extra, W, railW)
  if (left === null || span <= hi - lo) return c                    // fits the window: centred, nothing to pan
  return Math.max(Math.min(hi - span, c), Math.min(Math.max(lo, c), left))   // (its resting place within reach)
}
function clampLeft(l: number, V: number, W: number) {
  return V <= W - 32 ? Math.max(16, Math.min(W - V - 16, l)) : Math.max(W - V - 16, Math.min(16, l))
}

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
  /** Reload the graph, staying here (a sticky note was made or dismissed). */
  onRefresh: () => Promise<void>
  /** focus the prompt at the end (opened from a tree's ghost bubble) */
  compose?: boolean
  fork?: boolean               // the end composer sends as a new branch: a fork of the chat
  rev?: number                 // its conversation changed in the store: read again
  sent?: boolean               // just sent from here: kept at the end, its prompt field in view
  /** the search box, in this chat: turns not in `ids` fold to thin lines, the words are highlighted;
   *  `step` moves between the matches (its sign is the direction) */
  find?: { q: string; ids: Set<string>; step: number }
  /** zen mode: no wires, the minimap as thin lines */
  zen?: boolean
  /** full screen: where the title bar goes (the top bar's middle, between the search and the buttons) */
  barSlot?: HTMLElement | null
  /** A new chat, not sent yet: no turns, only its prompt (a draft under `key` meanwhile), in folder `dir`. */
  fresh?: { key: string; dir: string; doc: boolean; home: string }
  /** Timeline: where times are in this chat (the git sidebar's rows follow it, as they follow the canvas). */
  onTimeApi?: (api: CanvasApi | null) => void
  /** a document: its pages are a sequence a note can be inserted into */
  doc?: boolean
  /** open a turn in the other half of the screen (`here`: the turn this chat shows now, to stay at) */
  onSplit?: (t: Turn, focus?: string, here?: string) => void
  /** another chat is beside this one and takes Esc first */
  noEsc?: boolean
  /** a conversation's title (for the wire back from a fork) */
  titleOf?: (group: string) => string | undefined
}

/** What the user wrote (a note, a command, something pasted) is theirs to rewrite or delete in place. */
export const mine = (n: PathNode) => n.actor?.agent === 'editor' || n.actor?.agent === 'shell' || !!n.meta?.ref
/** A node's text, for the clipboard. */
const textOf = (n: PathNode) => n.content.flatMap(b => (b.t === 'text' ? [b.md] : b.t === 'code' ? [b.src] : [])).join('\n\n')
/** A card's text, for its copy button: its messages (not the steps between them). */
const copyOf = (items: Item[]) => items.flatMap(it => (it.type === 'msg' ? [textOf(it.node)] : [])).filter(Boolean).join('\n\n')
type Ref = { tree: string; node: string; turn?: string }
const CLIP = 'pt.clip'
/** What a node's ⋯ menu does, and the nodes being deleted (each can be undone for 5 seconds). */
interface NodeOps {
  newFrom: (n: PathNode) => void
  copyRef: (n: PathNode, turn?: string) => void
  copyContent: (n: PathNode) => void
  del: (n: PathNode) => void
  undo: (id: string) => void
  deleting: Set<string>
  openRef: (r: Ref) => void
}
const Ops = createContext<NodeOps | null>(null)

/** A prompt on its way: what was sent, and the reply as it streams in. */
interface Reply { model: string; live: Live; error?: string; done?: boolean; turn?: string; run?: string }
/** A prompt being sent, and its replies as they come: one, or one per model when sent to several. */
interface Pending { after: number; prompt: string; runs: Reply[]; settle?: string
  /** the turns there were when it was sent: any after them is the run's own, read in as it writes (drawn when it ends, not as an empty space above it) */
  upto?: number }   // settle: the turn it wrote, shown once the chat is read again
/** What a field after this turn sends to by default: the turn's model, or its editor or shell. */
const modelOf = (b: { nodes: PathNode[] }) => {
  const n = b.nodes.findLast(n => (n.actor?.model && n.actor.model !== '<synthetic>') || n.actor?.agent === 'editor' || n.actor?.agent === 'shell')
  if (!n?.actor?.model || n.actor.model === '<synthetic>') return n?.actor?.agent
  // another agent's CLI: its models go to it (a bare "gpt-…" would be taken for a Claude model)
  const cli = n.actor.agent === 'codex' || n.actor.agent === 'gemini' ? n.actor.agent : null
  return cli && !n.actor.model.startsWith(`${cli}/`) ? `${cli}/${n.actor.model}` : n.actor.model
}

/** The model that answered a turn. */
const replyModel = (b: { nodes: PathNode[] }) => b.nodes.findLast(n => n.role === 'assistant' && n.actor?.model && n.actor.model !== '<synthetic>')?.actor?.model

/** What a side question (ask) goes to: the turn's model; on a page or a note (the editor's) or a command,
 *  an agent: the default for new prompts if that is one, else Claude Opus. */
const askModel = (m: string | undefined, dflt: string) => (m && m !== EDITOR && m !== 'shell' ? m : dflt && dflt !== EDITOR && dflt !== 'shell' ? dflt : 'claude-opus-5-5')

/** What was last picked to send to in each chat (an agent, the shell, the editor): its prompt keeps it
 *  until another is picked. `agent`: the last agent, for going back from the shell or the editor. */
const PICKS = 'pt.picks'
interface Pick { model: string; agent?: string }
const picks = (): Record<string, Pick> => { try { return JSON.parse(localStorage.getItem(PICKS) ?? '{}') } catch { return {} } }
const setPick = (group: string, model: string) => {
  const { [group]: was, ...rest } = picks(), agent = model === SHELL || model.startsWith(EDITOR) ? was?.agent : model
  localStorage.setItem(PICKS, JSON.stringify(Object.fromEntries([...Object.entries(rest).slice(-400), [group, { model, ...(agent ? { agent } : {}) }]])))
}

interface Bubble { key: string; turn?: Turn; nodes: PathNode[] }
const EditOpener = createContext<((e: EditOpen) => void) | null>(null)
/** What is being edited in place (one element at a time), and how it ends. */
const Editing = createContext<{ e: EditOpen; done: (turn?: string | null) => void } | null>(null)
/** Retyping a message (SPEC §2.3): a prompt goes back into a composer where it was sent (a new branch
 *  when sent); a reply opens in the editor pane, saved as a sibling. */
const PromptEditor = createContext<((index: number, text: string) => void) | null>(null)
const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) }
const lerp = (a: DOMRect, b: DOMRect, e: number) =>
  new DOMRect(a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e, a.width + (b.width - a.width) * e, a.height + (b.height - a.height) * e)

export function ChatView({ turn, focus, from, mode, compose, fork: forking, rev, sent, title, turnsById, kids, settings, onOpen, zoomCanvas, onLeave, onClosed, onSent, onRefresh, find, zen, onTimeApi, doc, onSplit, noEsc, titleOf, barSlot, fresh }: Props) {
  const [nodes, setNodes] = useState<PathNode[] | null>(null)
  const nodesRef = useRef(nodes); nodesRef.current = nodes
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const animated = !!from && mode === 'full'
  const [phase, setPhase] = useState<'enter' | 'open' | 'exit'>(animated ? 'enter' : 'open')
  const [ghost, setGhost] = useState<DOMRect | null>(animated ? from! : null)
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const col = useRef<HTMLDivElement>(null)

  const turnsRef = useRef(turnsById); turnsRef.current = turnsById
  useEffect(() => {
    let live = true
    setError(null)
    if (fresh) { setNodes([]); return }
    // what was fetched before (a hover, an earlier visit) is shown at once; then a fresh copy, always,
    // so nothing written since (an agent still working) is missing
    const show = (fresh: boolean) => getPath(turn.tree, turn.last, fresh).then(async n => {
      // started from a note, a document or another chat: what it was started from is drawn above it
      // (it is the context it was given; seeing it there says so)
      const r = n[0] && turnsRef.current.get(`${turn.group}/${n[0].id}`)
      const from = r?.spawn === 'seed' && r.parent ? turnsRef.current.get(r.parent) : undefined
      const pre = from ? await getPath(from.tree, from.last, fresh).catch(() => [] as PathNode[]) : []
      if (live) setNodes([...pre, ...n])
    })
    show(false).then(() => show(true), () => show(true)).catch(e => live && setError((e as Error).message ?? String(e)))
    return () => { live = false }
  }, [turn.tree, turn.last, attempt, rev])

  // ---- bubbles: one per turn; shown from the compaction above the target unless expanded --------
  const bubbles = useMemo(() => {
    const out: Bubble[] = []
    const groupOf = new Map<string, string>()        // a node's tree → its conversation (the path may begin in another)
    for (const t of turnsById.values()) groupOf.set(t.tree, t.group)
    let skip = false
    for (let n of nodes ?? []) {
      const t = turnsById.get(`${(n.tree && groupOf.get(n.tree)) ?? turn.group}/${n.id}`)
      if (t) skip = !!t.auto && t.role === 'system'   // an agent's own setup (Codex's instructions): never drawn
      if (skip) continue
      // an agent's notes to itself mid-run (Codex's "<command_sessions>…", "<turn_aborted>…"): not shown,
      // but for a stopped run, which says so
      const note = n.role === 'system' && n.actor?.provider === 'codex' && n.content[0]?.t === 'text' ? /^\s*<([a-z_]+)>/.exec(n.content[0].md)?.[1] : undefined
      if (note && note !== 'turn_aborted') continue
      if (note) n = { ...n, content: [{ t: 'text', md: '*Stopped before it finished.*' }] }
      if (t || !out.length) out.push({ key: n.id, turn: t, nodes: [n] })
      else out.at(-1)!.nodes.push(n)
    }
    return out
  }, [nodes, turnsById, turn.group])
  const target = focus ?? turn.first
  const targetIdx = Math.max(0, bubbles.findIndex(b => b.nodes.some(n => n.id === target)))
  const compactBefore = (i: number) => { for (let j = Math.min(i, bubbles.length - 1); j > 0; j--) if (bubbles[j].turn?.kind === 'compact') return j; return 0 }
  const [start, setStart] = useState<number | null>(null)
  // a fork (SPEC §2.1): shown from where it leaves the main line, not with the context above it, which
  // a wire at its top leads back to. The main line (at each turn, the continuation with the most below
  // it, as the path's own way down picks; the next page, in a document) shows it all.
  const fork = useMemo(() => {
    const sizes = new Map<string, number>()
    const size = (t: Turn): number => {
      let n = sizes.get(t.id)
      if (n === undefined) { sizes.set(t.id, 0); n = 1 + (kids.get(t.id) ?? []).reduce((a, k) => a + size(k), 0); sizes.set(t.id, n) }
      return n
    }
    for (let i = Math.min(targetIdx, bubbles.length - 1); i >= 0; i--) {
      const t = bubbles[i].turn
      let parent = t?.parent
      while (parent && turnsById.get(parent)?.auto && turnsById.get(parent)?.role === 'system') parent = turnsById.get(parent)!.parent   // (through a hidden setup turn)
      if (!t || !parent) continue
      if (i === 0 || bubbles[i - 1].turn?.id !== parent) return { at: i, parent }   // from another conversation
      const sibs = (kids.get(parent) ?? []).filter(x => !x.spawn)
      const main = sibs.reduce<Turn | undefined>((a, x) => (!a || size(x) > size(a) || (size(x) === size(a) && x.ts < a.ts) ? x : a), undefined)
      if (main && main.id !== t.id && parent === t.parent) return { at: i, parent }
    }
    return null
  }, [bubbles, kids, targetIdx, turnsById])
  const forkAt = fork?.at ?? 0
  const first = Math.max(forkAt, settings.expandCompacted ? 0 : start ?? compactBefore(targetIdx))
  // sending from an earlier turn: the turns below it go (animated), the new branch grows in their place
  const [pending, setPending] = useState<Pending | null>(null)
  const [cut, setCut] = useState<number | null>(null)
  const shown = useMemo(() => bubbles.slice(first, cut === null ? undefined : cut + 1), [bubbles, first, cut])
  // the search box, in this chat: which turns match (the rest fold to lines; a click opens one)
  const findIdx = useMemo(() => (find?.q ? bubbles.flatMap((b, i) => (b.turn && find.ids.has(b.turn.id) ? [i] : [])) : null), [find?.q, find?.ids, bubbles])
  const [reveal, setReveal] = useState<Set<number>>(new Set())
  useEffect(() => setReveal(new Set()), [find?.q])
  const allDrafts = useDrafts()
  const [opened, setOpened] = useState<Set<string>>(new Set())      // "branch here" composers opened (maybe still empty)
  const lastIdx = bubbles.length - 1
  const stopRuns = useRef<(() => void)[]>([])
  useEffect(() => () => stopRuns.current.forEach(f => f()), [])
  /** Send to one model, or to several: each its own run and its own branch (the first keeps `branch`,
   *  the rest always branch, so they are siblings under the same turn). Once all are done, the
   *  first reply that came opens. */
  // while a reply or a command's output streams in: the view glides to its end (eased, about 150 ms per
  // step, so it keeps up), unless the reader scrolled up to read
  // Any scroll the reader makes (wheel, keys, scrollbar, touch) stops it; coming back to the end (the
  // reply's last line in view) starts it again. Its own steps are told apart by where they left the view.
  const following = useRef(false), glide = useRef(0), placedAt = useRef(-1)
  const endGap = () => {
    const sc = scroller.current, end = content.current?.querySelector('.pending') as HTMLElement | null
    return sc && end ? end.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom + 28 : 0
  }
  const follow = () => {
    const s = scroller.current
    if (!s || glide.current) return
    const step = () => {
      const d = endGap()
      if (!following.current || d < 1) { glide.current = 0; return }
      s.scrollTop += Math.max(1, d * 0.22)
      placedAt.current = s.scrollTop
      glide.current = requestAnimationFrame(step)
    }
    glide.current = requestAnimationFrame(step)
  }
  useEffect(() => {
    const s = scroller.current
    if (!s) return
    const on = () => {
      if (Math.abs(s.scrollTop - placedAt.current) < 2) return     // its own step
      placedAt.current = -1
      const atEnd = endGap() < 60
      if (atEnd !== following.current) { following.current = atEnd; if (atEnd) follow() }
    }
    const wheel = (e: WheelEvent) => { if (e.deltaY < 0) following.current = false }
    s.addEventListener('scroll', on, { passive: true }); s.addEventListener('wheel', wheel, { passive: true })
    return () => { s.removeEventListener('scroll', on); s.removeEventListener('wheel', wheel) }
  }, [])
  useEffect(() => { if (pending && following.current) follow() }, [pending])   // eslint-disable-line react-hooks/exhaustive-deps
  // scrolled up from the end: a ↓ at the bottom goes back down (and follows a reply as it comes again)
  const [away, setAway] = useState(false)
  useEffect(() => {
    const s = scroller.current
    if (!s) return
    let raf = 0
    const check = () => { raf = 0; setAway(s.scrollHeight - s.scrollTop - s.clientHeight > 240) }
    const on = () => { if (!raf) raf = requestAnimationFrame(check) }
    check()
    s.addEventListener('scroll', on, { passive: true })
    const ro = new ResizeObserver(on); if (content.current) ro.observe(content.current)
    return () => { s.removeEventListener('scroll', on); ro.disconnect(); cancelAnimationFrame(raf) }
  }, [])
  const toEnd = () => {
    const s = scroller.current
    if (!s) return
    s.scrollTo({ top: s.scrollHeight, behavior: 'smooth' })
    if (pending) { following.current = true; window.setTimeout(follow, 400) }
  }
  // a script: the editor writes code in its language; the shell: this chat's commands for ↑
  const docLang = useMemo(() => {
    const n = nodes?.find(x => x.source?.adapter === 'script')
    return (n?.content.find(x => x.t === 'code') as { lang?: string } | undefined)?.lang
  }, [nodes])
  const shellHist = useMemo(() => (nodes ?? []).filter(n => n.actor?.agent === 'shell').map(n => (n.content.find(x => x.t === 'code') as { src: string } | undefined)?.src ?? '').filter(Boolean), [nodes])
  const atOf = (i: number) => { const n = bubbles[i]?.nodes.at(-1); return n ? { tree: n.tree, node: n.id } : undefined }
  // reopened at a turn that just ran, with prompts queued behind it: the first is sent now, the rest wait
  const handedOff = useRef(false)
  useEffect(() => {
    if (handedOff.current || !nodes || !bubbles.length) return
    const q = handoff.get(turn.id)
    if (!q?.length) return
    handedOff.current = true
    handoff.delete(turn.id)
    setQueued(q.slice(1))
    send(bubbles.length - 1, q[0].text, q[0].models, q[0].branch)
  }, [nodes, bubbles.length])   // eslint-disable-line react-hooks/exhaustive-deps
  // a Codex chat whose last turn never ended (its process was stopped: the laptop slept, the server
  // restarted): said so at the end, with a button to carry on
  const lastNode = bubbles.at(-1)?.nodes.at(-1), lastTree = lastNode?.home ?? lastNode?.tree
  const [stopped, setStopped] = useState<{ at: string; stuck?: boolean } | null>(null)
  // working on a turn this page is not following (begun before a reload or a restart, or in a
  // terminal): said so, with what it is doing, as its session file is written
  const [working, setWorking] = useState<{ what: string; since?: string } | null>(null)
  useEffect(() => {
    if (!lastTree?.startsWith('cx_') || pending) { setStopped(null); setWorking(null); return }
    let live = true, t = 0
    const check = () => fetch(`/api/codexstate?tree=${encodeURIComponent(lastTree)}`).then(r => r.json())
      .then((r: { open?: string; running?: boolean; stuck?: boolean; doing?: { what: string; since?: string } }) => {
        if (!live) return
        setStopped(r.open && !r.running ? { at: r.open, stuck: r.stuck } : null)
        setWorking(r.open && r.running ? r.doing ?? { what: 'working' } : null)
        t = window.setTimeout(check, r.open && r.running ? 2500 : 15_000)
      }).catch(() => { if (live) t = window.setTimeout(check, 15_000) })
    check()
    return () => { live = false; clearTimeout(t) }
  }, [lastTree, nodes, pending])
  const [, tick] = useState(0)
  useEffect(() => { if (!working) return; const iv = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(iv) }, [working])
  // written while a turn runs: queued, sent when it ends
  const [queued, setQueued] = useState<Queued[]>([])
  const queuedRef = useRef(queued); queuedRef.current = queued
  const [composerGen, setComposerGen] = useState(0)        // a new field once its text was queued
  // a send that came to nothing (every run failed): its error stays shown, and the field is back below it
  const failed = !!pending && pending.runs.length > 0 && pending.runs.every(r => r.done && !r.turn && !!r.error)
  /** Follows run `id` (its events from the start: the server keeps them), as reply `k` of what is pending. */
  const watch = (id: string, k: number, onEnd: (turn: string | undefined, error: string | undefined, lost: boolean) => void) => {
    const upd = (f: (r: Reply) => Reply) => setPending(p => p && { ...p, runs: p.runs.map((r, j) => (j === k ? f(r) : r)) })
    upd(r => ({ ...r, run: id }))                     // (for its Stop button)
    stopRuns.current.push(runEvents(id, e => {
      if (e.type === 'result' && e.is_error) upd(r => ({ ...r, error: String(e.result ?? 'the agent reported an error') }))
      else if (e.type === 'pt_done') { upd(r => ({ ...r, done: true, error: e.error ?? r.error, turn: e.turn })); onEnd(e.turn, e.error, !!e.lost) }
      else upd(r => ({ ...r, live: liveStep(r.live, e) }))
    }))
  }
  /** A turn written at the end of this chat: the chat is read again (its path runs on down to the
   *  newest turn), and what was pending gives way to it once it is there. Nothing is rebuilt. */
  const settle = async (turnId = '') => {
    setPending(p => p && { ...p, settle: turnId || 'done' })
    forgetPaths()
    try { await reload() } finally { setTimeout(() => setPending(p => (p?.settle ? null : p)), 4000) }   // (in case it never shows)
  }
  /** `dk`: the draft it was written in (the field's of turn `i`, unless it is a command put above the chat's prompt). */
  const send = async (i: number, text: string, models: string[], branch: boolean, dk?: string) => {
    const b = bubbles[i], node = b.nodes.at(-1)!, key = dk ?? b.turn?.id ?? b.key
    const atEnd = i === lastIdx && !branch && models.length === 1
    setPending({ after: i, upto: bubbles.length, prompt: text, runs: models.map(model => ({ model, live: liveInit() })) })
    let left = models.length
    const turns: (string | undefined)[] = []          // each run's new turn, in the order of `models`
    let lost = false                                  // (its stream given up on: the store has what it wrote)
    const finished = () => {
      if (--left) return
      const t = turns.find(Boolean)
      const q = queuedRef.current
      if ((t || lost) && atEnd && (!t || t.startsWith(`${turn.group}/`))) settle(t)                        // queued prompts follow from the chat's new end
      else if (t) { if (q.length) { handoff.set(t, q); setQueued([]) } onSent(t) }   // a branch: shown from where it leaves
      else if (i < lastIdx) {                          // nothing came of a branch: its prompt goes back into its field
        drafts.save(key, key, [text, ...q.map(x => x.text)].join('\n\n'), models[0])
        setQueued([]); setCut(null); setOpened(o => new Set(o).add(key))
      } else if (!q.length) { drafts.save(key, b.turn?.id ?? b.key, text, models[0]); setComposerGen(n => n + 1) }
      // nothing came of it at all (no text, no turn): not shown as sent; the reason above the field
      if (!t && !lost) setPending(p => {
        if (!p || p.runs.some(r => r.turn || r.live.out.length || r.live.partial)) return p
        setError(p.runs.map(r => r.error).find(Boolean) ?? 'no reply came')
        return null
      })   // at the end: the error stays shown, the prompt back in the field
    }
    const errs: string[] = []
    const ids = await Promise.all(models.map((model, k) => sendPrompt({ tree: node.tree, node: node.id, text, model, branch: branch || k > 0 })
      .catch(e => { errs[k] = (e as Error).message; return null })))
    // not taken at all (the server refused it): no prompt shown as sent; it is back in its field, the
    // reason said above it
    if (ids.every(x => x === null)) {
      setPending(null)
      const q = queuedRef.current
      drafts.save(key, key, [text, ...q.map(x => x.text)].join('\n\n'), models[0]); setQueued([])
      if (i < lastIdx) setOpened(o => new Set(o).add(key)); else setComposerGen(n => n + 1)
      setError(errs.find(Boolean) ?? 'not sent')
      return
    }
    ids.forEach((x, k) => { if (x === null) { setPending(p => p && { ...p, runs: p.runs.map((r, j) => (j === k ? { ...r, error: errs[k], done: true } : r)) }); finished() } })
    drafts.remove(key)
    setOpened(o => { const n = new Set(o); n.delete(key); return n })
    if (i < lastIdx) setTimeout(() => setCut(i), 380)            // after the leaving animation
    following.current = true
    requestAnimationFrame(follow)
    ids.forEach((run, k) => { if (run) watch(run, k, (t, err, gone) => { if (!err) turns[k] = t; if (gone) lost = true; finished() }) })
  }
  // what was pending, once the turn it wrote is in the chat: gone (the turn is drawn in its place)
  useEffect(() => {
    // (the chat read again after the run ended: what it wrote is in it now)
    if (pending?.settle) setPending(null)
  }, [nodes])   // eslint-disable-line react-hooks/exhaustive-deps
  // prompts queued behind a turn that has ended: the next is sent from the chat's new end
  useEffect(() => {
    if (pending || working || !queued.length || !nodes || !bubbles.length) return
    const [q, ...rest] = queued
    setQueued(rest)
    send(bubbles.length - 1, q.text, q.models, q.branch)
  }, [pending, working, queued, nodes, bubbles.length])   // eslint-disable-line react-hooks/exhaustive-deps
  // opened (or the page reloaded) while this chat is answering: the run is shown and followed, from
  // the server's record of it (nothing about it is kept only in the page)
  const attached = useRef(false)
  useEffect(() => {
    if (attached.current || !nodes?.length || pending || fresh) return
    attached.current = true
    // a run of this chat: in the chat the shown path ends in, and from a turn on it (a fork shows its
    // parent's earlier turns, but a run going on in the parent is not the fork's)
    const end = nodes.at(-1)!, ids = new Set(nodes.map(n => n.id))
    fetch('/api/live').then(r => r.json()).then((r: { runs: { id: string; tree: string; node?: string; prompt: string; model: string }[] }) => {
      const mine = r.runs.filter(x => x.tree === end.tree && (!x.node || ids.has(x.node)))
      // none (yet: a new chat's run is labelled with it once its session is read in): asked again when the
      // chat next changes, as it does while an agent writes to it
      if (!mine.length) { attached.current = false; return }
      setPending({ after: bubbles.length - 1, upto: bubbles.length, prompt: mine[0].prompt, runs: mine.map(x => ({ model: x.model, live: liveInit() })) })
      const sc = scroller.current                     // (followed if the view is at the chat's end)
      following.current = !!sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < sc.clientHeight * 0.6
      mine.forEach((x, k) => watch(x.id, k, (t, err) => { if (!err) settle(t) }))
    }).catch(() => { attached.current = false })
  }, [nodes])   // eslint-disable-line react-hooks/exhaustive-deps

  // a new chat's first prompt: a chat of its own in the folder (one per model, if sent to several; the
  // first to answer opens here), then the view is that chat's
  // the title: double-click to rename; saved on Enter or when the field is left (Esc: unchanged)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renamed, setRenamed] = useState<string | null>(null)
  const shownTitle = renamed ?? title ?? turn.title
  const saveTitle = () => {
    const t = renaming?.trim()
    setRenaming(null)
    if (!t || t === shownTitle) return
    setRenamed(t)
    setTitle(turn.group, t).then(() => onRefresh?.(), () => setRenamed(null))
  }
  const [folder, setFolder] = useState(() => fresh ? tildeOf(fresh.dir, fresh.home) : '')
  const startNew = async (text: string, models: string[]) => {
    if (!fresh) return
    setPending({ after: -1, prompt: text, runs: models.map(model => ({ model, live: liveInit() })) })
    const upd = (k: number, f: (r: Reply) => Reply) => setPending(p => p && { ...p, runs: p.runs.map((r, j) => (j === k ? f(r) : r)) })
    let opened = false
    try {
      const f = folder.trim(), { path } = await makeDir(f.startsWith('~') ? fresh.home + f.slice(1) : f || fresh.dir)
      const ids = await Promise.all(models.map(model => newChat({ cwd: path, text, model, ...(fresh.doc ? { doc: true } : {}) })))
      drafts.remove(fresh.key)
      ids.forEach((run, k) => stopRuns.current.push(runEvents(run, e => {
        if (e.type === 'result' && e.is_error) upd(k, r => ({ ...r, error: String(e.result ?? 'the agent reported an error') }))
        else if (e.type === 'pt_done') {
          upd(k, r => ({ ...r, done: true, error: e.error ?? (e.turn ? r.error : r.error ?? 'nothing was written'), turn: e.turn }))
          if (e.turn && !e.error && !opened) {
            opened = true
            const q = queuedRef.current                  // (prompts sent while it ran: the opened chat sends them)
            if (q.length) { handoff.set(e.turn, q); setQueued([]) }
            onSent(e.turn)
          }
        } else upd(k, r => ({ ...r, live: liveStep(r.live, e) }))
      })))
    } catch (e) { upd(0, r => ({ ...r, error: (e as Error).message, done: true })) }
  }

  /** A document: a note typed after a page goes in between it and the next page (not a branch). */
  const insert = async (i: number, text: string) => {
    const b = bubbles[i], key = b.turn?.id ?? b.key, after = b.nodes.at(-1)!, next = bubbles[i + 1]?.nodes[0]
    try {
      await insertNode({ tree: after.tree, after: after.id, before: next?.id, text })
      drafts.remove(key)
      setOpened(o => { const n = new Set(o); n.delete(key); return n })
      await reload()
    } catch (e) { setError((e as Error).message) }
  }

  // opened to continue it: the end's prompt in view (its field takes the focus itself)
  useEffect(() => {
    if (!compose || !nodes) return
    const t = setTimeout(() => {
      const c = content.current?.querySelector('.composer-slot.end .composer') as HTMLElement | null
      c?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      ;(c?.querySelector('.cm-content') as HTMLElement | null)?.focus({ preventScroll: true })
    }, 420)
    return () => clearTimeout(t)
  }, [compose, !!nodes])                            // eslint-disable-line react-hooks/exhaustive-deps

  // scroll the target near the top once the path is in
  const pendingJump = useRef<number | null>(null)
  const scrollTo = (el: HTMLElement, margin: number) => {
    const s = scroller.current!
    s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top - margin
  }
  const placedFor = useRef<string | null>(null)       // (a reload from a live update keeps the reader's place)
  useLayoutEffect(() => {
    if (!nodes) return
    const el = content.current?.querySelector(`[data-node="${target}"]`) as HTMLElement | null
    const b = el?.closest('.bubble') as HTMLElement | null
    if (!b || placedFor.current === target) return
    placedFor.current = target
    // (a fork opened at its start: the wire back above it in view too)
    const ff = targetIdx === first ? content.current?.querySelector('.fork-from') as HTMLElement | null : null
    const at = ff ?? (el!.closest('details') ? b : el!)
    const place = sent || compose ? () => {            // the prompt field at the bottom of the view, what was just written above it
      const sc = scroller.current!, slot = content.current?.querySelector('.composer-slot.end') as HTMLElement | null
      if (slot) sc.scrollTop += Math.max(0, slot.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom + 28)
    } : () => scrollTo(at, 90)
    place()
    // held there while what is above it renders (rich bubbles, images, equations change its height),
    // until the reader scrolls or a few seconds pass
    const s = scroller.current, c = content.current
    if (!s || !c) return
    let held = true
    const until = performance.now() + 4000
    const ro = new ResizeObserver(() => { if (held && performance.now() < until && at.isConnected) place() })
    ro.observe(c)
    const stop = () => { held = false; ro.disconnect() }
    const t = setTimeout(stop, 4000)
    s.addEventListener('wheel', stop, { passive: true, once: true })
    s.addEventListener('pointerdown', stop, { once: true })
    addEventListener('keydown', stop, { once: true })
    return () => { stop(); clearTimeout(t); s.removeEventListener('wheel', stop); s.removeEventListener('pointerdown', stop); removeEventListener('keydown', stop) }
  }, [nodes, target]) // eslint-disable-line react-hooks/exhaustive-deps
  const jumpRef = useRef<(i: number) => void>(() => {}); jumpRef.current = i => jumpTo(i)
  const jumpTo = (i: number) => {
    if (i >= bubbles.length) {                      // the prompt field: all of it in view, at the bottom
      const sc = scroller.current, slot = content.current?.querySelector('.composer-slot.end .composer') as HTMLElement | null
      if (sc && slot) sc.scrollTop += slot.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom + 40
      return
    }
    i = Math.max(0, Math.min(bubbles.length - 1, i))
    if (i < forkAt) return                          // above a fork's start: its context is elsewhere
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

  // the search: Enter / ⇧Enter step through the matches; a new query goes to the first one from here
  const lastStep = useRef(find?.step ?? 0)
  useEffect(() => {
    if (!find || !findIdx?.length) return
    const d = find.step - lastStep.current
    lastStep.current = find.step
    const here = cur.i
    const next = d < 0 ? findIdx.findLast(i => i < here) ?? findIdx.at(-1)! : findIdx.find(i => (d > 0 ? i > here : i >= here)) ?? findIdx[0]
    jumpTo(next)
  }, [find?.step, findIdx])                          // eslint-disable-line react-hooks/exhaustive-deps
  // and its words, highlighted where they are in the text
  useEffect(() => {
    const words = (find?.q ?? '').toLowerCase().split(/\s+/).filter(w => w.length > 1)
    const c = col.current
    if (!words.length || !c || typeof Highlight === 'undefined') { CSS.highlights?.delete('pt-find'); return }
    const t = setTimeout(() => {
      const ranges: Range[] = []
      const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.parentElement?.closest('.composer, .chat-bar, .katex-mathml, .miss') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
      for (let n = w.nextNode() as Text | null; n && ranges.length < 2000; n = w.nextNode() as Text | null) {
        const s = n.data.toLowerCase()
        for (const word of words) for (let i = s.indexOf(word); i >= 0; i = s.indexOf(word, i + word.length)) {
          const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + word.length); ranges.push(r)
        }
      }
      CSS.highlights.set('pt-find', new Highlight(...ranges))
    }, 60)
    return () => { clearTimeout(t); CSS.highlights?.delete('pt-find') }
  }, [find?.q, shown, live, reveal])

  // ---- the turn on screen (for the rail and for leaving) ----------------------------------------
  const [cur, setCur] = useState({ i: targetIdx, f: 0 })
  // the spine: a wheel over it (a narrow strip on the wire) steps turn by turn, like the minimap
  const spineStep = useWheelStep(cur.i, forkAt, bubbles.length, i => jumpRef.current(i))
  const spineEl = useRef<HTMLDivElement | null>(null)
  const spineHit = (el: HTMLDivElement | null) => {
    if (el === spineEl.current) return
    const h = (e: WheelEvent) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && spineStep(e)) { e.preventDefault(); e.stopPropagation() } }
    spineEl.current?.removeEventListener('wheel', (spineEl.current as any).__h)
    if (el) { el.addEventListener('wheel', h, { passive: false }); (el as any).__h = h }
    spineEl.current = el
  }
  useEffect(() => {
    const s = scroller.current
    if (!s) return
    let frame = 0
    const measure = () => {
      frame = 0
      const line = s.getBoundingClientRect().top + s.clientHeight * 0.35
      // the turns, and the prompt field at the end (the minimap's last line: its index is one past them)
      const els = [...s.querySelectorAll<HTMLElement>('.bubble[data-index], .composer-slot.end[data-index]')]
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

  // ---- the column's zoom (full screen): its width and text scale together; it can be panned sideways ---
  const [W, setW] = useState(0)
  useEffect(() => {
    const s = scroller.current
    if (!s) return
    const ro = new ResizeObserver(() => setW(s.clientWidth))
    ro.observe(s)
    return () => ro.disconnect()
  }, [])
  const [zoom, setZoom] = useState<{ z: number; left: number | null }>(() => ({ z: Number(localStorage.getItem(ZOOM_KEY)) || 1, left: null }))
  useEffect(() => { localStorage.setItem(ZOOM_KEY, String(Math.max(1, zoom.z))) }, [zoom.z])   // (smaller is on the way out)
  // sticky notes beside the column: they count as part of it, for zooming out (all of a note fits on
  // screen), panning, centring (room on the right) and where the minimap gives way
  const [noteSide, setNoteSide] = useState(false)
  const extra = noteSide ? NOTE_GAP + NOTE_W + 12 : 0
  const railW = (W > 900 ? 220 : W > 640 ? 176 : 0) / (zen ? 2 : 1)                // zen: a slimmer minimap; a narrow pane: none
  // its width at zoom 1: the full screen's column, or all a narrower pane has (the minimap then waits
  // under its edge, peeking out; zooming out makes room for it)
  const base = Math.max(Math.min(MIN_COL, W - 32), Math.min(800, W - GUTTER - 16))
  const besideRail = (W - GUTTER - railW - 16) / base                                // the zoom at which the minimap fits beside it
  const zMin = Math.max(0.3, Math.min(1, (base + MIN_COL) / 2 / base, railW ? besideRail : 1, extra ? (W - 32 - extra) / base : 1))   // halfway down to MIN_COL, till the minimap fits, or till the notes fit
  const V = base * Math.max(zMin, zoom.z)
  // centred; in a narrow window the space on the left is used, down to a narrow gutter
  // centred with its notes when both fit beside the minimap; else the column alone as before (zooming
  // out or panning brings the notes in)
  const E = V + extra
  const defLeft = centred(V, extra, W, railW)
  // reaching the minimap: it goes on top. The column always counts; a note only while it is on screen
  // under where the minimap is (one many pages away is no reason to hide it)
  const [noteAt, setNoteAt] = useState<{ id: string; top: number; anchor: number }[]>([])    // sticky notes, placed
  const [noteUnder, setNoteUnder] = useState(false)
  const [notesInView, setNotesInView] = useState(false)     // any note beside the text on screen (top to bottom)
  const colLeft = W > 0 ? placeLeft(zoom.left, V, extra, notesInView, W, railW) : defLeft
  const overRail = W > 0 && (colLeft + V > W - railW - 8 || (noteUnder && colLeft + E > W - railW - 8))
  useEffect(() => {
    const sc = scroller.current
    if (!sc || !extra) { setNoteUnder(false); setNotesInView(false); return }
    let raf = 0
    const check = () => {
      raf = 0
      const r = sc.getBoundingClientRect(), edge = r.right - railW - 8
      const shown = [...sc.querySelectorAll<HTMLElement>('.sticky')].map(n => n.getBoundingClientRect()).filter(b => b.bottom > r.top + 60 && b.top < r.bottom - 12)
      setNotesInView(shown.length > 0)
      setNoteUnder(!!railW && shown.some(b => b.right > edge))
    }
    const on = () => { if (!raf) raf = requestAnimationFrame(check) }
    check()
    sc.addEventListener('scroll', on, { passive: true })
    return () => { sc.removeEventListener('scroll', on); cancelAnimationFrame(raf) }
  }, [extra, railW, noteAt, zoom, W])
  // (full screen and a half of a split are the same view: everything here is for both)
  const geom = useRef({ full: false, base, zMin, defLeft, left: colLeft, W, extra, rail: railW, notes: false }); geom.current = { full: W > 0, base, zMin, defLeft, left: colLeft, W, extra, rail: railW, notes: notesInView }
  const zoomRef = useRef(zoom); zoomRef.current = zoom
  // During a gesture the content is only transformed (visual position = t + s·layout position), which
  // the compositor does without layout or a render; a pause commits it as a real zoom, once.
  const barRef = useRef<HTMLDivElement>(null)
  const gesture = useRef<{ s: number; tx: number; ty: number; z0: number; l0: number; timer: number; px: number; py: number } | null>(null)
  // where to scroll after the real zoom, and an element under the pointer to hold still (zoom rounds
  // each element's size, so over a long chat the arithmetic alone drifts)
  const pendingScroll = useRef<{ top: number; el: Element | null; y: number } | null>(null)
  useLayoutEffect(() => {
    const c = content.current, s = scroller.current
    if (gesture.current || !c) return
    c.style.transform = ''; c.style.transformOrigin = ''; c.style.willChange = ''
    const p = pendingScroll.current
    if (p && s) {
      s.scrollTop = p.top
      if (p.el?.isConnected) s.scrollTop += p.el.getBoundingClientRect().top - p.y
    }
    pendingScroll.current = null
  }, [zoom])
  // The zoom is a transform of a column laid out at its width for zoom 1, so the text never reflows (CSS
  // `zoom` lays it out again at rounded font sizes, which moves line breaks) and a change of zoom is only
  // a raster, never a layout of the chat. The margin below gives the scroll height the scaled size.
  const [colH, setColH] = useState(0)
  useLayoutEffect(() => {
    const c = col.current
    if (!c) return
    const ro = new ResizeObserver(() => setColH(c.offsetHeight))
    ro.observe(c)
    return () => ro.disconnect()
  }, [])
  const zc = Math.max(zMin, zoom.z)
  const colStyle: React.CSSProperties | undefined = W
    ? { width: base, minWidth: 0, marginLeft: colLeft, transform: zc === 1 ? undefined : `scale(${zc})`, transformOrigin: '0 0', marginBottom: colH * (zc - 1) } : undefined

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
  const noEscRef = useRef(noEsc); noEscRef.current = noEsc
  /** Open beside: the turn this chat shows now, so it stays there. */
  const besides = onSplit && ((t: Turn, focus?: string) => onSplit(t, focus, bubbles[cur.i]?.nodes[0]?.id))
  const besidesRef = useRef(besides); besidesRef.current = besides
  // a document's internal links (citations, figure and section references): to its pages
  const pdfNav = useMemo(() => {
    const at = (page: number) => bubbles.findIndex(b => b.nodes.some(n => n.content.some(c => c.t === 'page' && c.page === page)))
    return {
      goto: (page: number, frac: number) => {
        const i = at(page)
        if (i < 0) return
        jumpTo(i)
        requestAnimationFrame(() => {
          const el = content.current?.querySelector(`.bubble[data-index="${i}"] .pdfpage`) as HTMLElement | null, s = scroller.current
          if (el && s) s.scrollTop += el.getBoundingClientRect().top + frac * el.offsetHeight - s.getBoundingClientRect().top - 90
        })
      },
      split: besides && ((page: number) => { const b = bubbles[at(page)]; if (b?.turn) besidesRef.current?.(b.turn, b.nodes[0].id) }),
    }
  }, [bubbles, !!besides]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !noEscRef.current && !(e.target as HTMLElement)?.closest?.('input, textarea, .cm-editor, select')) exitRef.current()
      if (keys.is(e, 'ask') && askRef.current('ask')) e.preventDefault()      // ask about the selection
      if (keys.is(e, 'note') && askRef.current('note')) e.preventDefault()    // annotate it
    }
    addEventListener('keydown', onKey)
    // pinch out (ctrl-wheel) leaves; the browser must never zoom the page
    const el = root.current!
    let out = 0, t = 0
    const onWheel = (e: WheelEvent) => {
      const k = e.deltaMode ? 16 : 1, dx = e.deltaX * k, dy = e.deltaY * k
      const G = geom.current, s = scroller.current, c = content.current
      const C = zoomRef.current, L = gesture.current
      const Z = L ? { z: L.z0 * L.s, left: L.tx + L.s * L.l0 } : { z: Math.max(G.zMin, C.z), left: G.left }
      // move the content by an affine step; a pause commits it
      const step = (r: number, vx: number, vy: number, dx = 0) => {
        const px = e.clientX, py = e.clientY
        if (!s || !c) return
        const l = gesture.current ?? (gesture.current = { s: 1, tx: 0, ty: 0, z0: Math.max(G.zMin, C.z), l0: G.left, timer: 0, px: 0, py: 0 })
        l.s *= r; l.tx = vx * (1 - r) + r * l.tx - dx; l.ty = vy * (1 - r) + r * l.ty
        // sideways, or zooming around the pointer: centred while all of it fits beside the minimap; else
        // panned only as far as brings an edge in (placeLeft)
        l.tx = placeLeft(l.tx + l.s * l.l0, G.base * l.z0 * l.s, G.extra, G.notes, G.W, G.rail) - l.s * l.l0
        c.style.transformOrigin = '0 0'; c.style.willChange = 'transform'
        c.style.transform = `translate(${l.tx}px,${l.ty}px) scale(${l.s})`
        const bar = barRef.current
        if (bar?.classList.contains('float')) { bar.style.left = `${l.tx + l.s * l.l0}px`; bar.style.width = `${G.base * l.z0 * l.s}px` }
        clearTimeout(l.timer)
        l.px = px; l.py = py
        l.timer = window.setTimeout(commit, 150)
      }
      // full screen: a pinch over the column scales it (and its text), around the pointer; two fingers
      // sideways pan it once it is bigger than its smallest. Pinching out at the smallest leaves.
      if (G.full && s && !(e.ctrlKey || e.metaKey) && Math.abs(dx) > Math.abs(dy)) {
        e.preventDefault()
        step(1, 0, 0, dx)
        return
      }
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      const now = performance.now()
      if (now - t > 300) out = 0
      t = now
      if (G.full && s) {
        // no commit (a long relayout) while the fingers still move, even with nothing left to scale
        const L2 = gesture.current
        if (L2) { clearTimeout(L2.timer); L2.timer = window.setTimeout(commit, 150) }
        const want = Z.z * Math.exp(-dy * 0.01), z = Math.max(G.zMin, Math.min(3, want))
        // what a pinch out goes past the smallest counts towards leaving, so one long pinch still leaves
        out = want < G.zMin ? out + Math.log(G.zMin / want) / 0.01 : 0
        if (out > ESCAPE) { cancelLive(); exitRef.current(); return }
        if (Math.abs(z - Z.z) < 1e-6) return
        const sr = s.getBoundingClientRect()
        step(z / Z.z, e.clientX - sr.left, e.clientY - sr.top + s.scrollTop)
        return
      }
      out = Math.max(0, out + dy)
      if (out > ESCAPE) exitRef.current()
    }
    const commit = () => {
      const l = gesture.current, s = scroller.current
      if (!l) return
      gesture.current = null
      const pad = col.current?.offsetTop ?? 0                   // above the column nothing scales
      const el = document.elementFromPoint(l.px, l.py)
      const at = el && content.current?.contains(el) ? el : null
      pendingScroll.current = s ? { top: s.scrollTop - l.ty + pad * (1 - l.s), el: at, y: at?.getBoundingClientRect().top ?? 0 } : null
      setZoom({ z: l.z0 * l.s, left: l.tx + l.s * l.l0 })
    }
    const cancelLive = () => { if (gesture.current) clearTimeout(gesture.current.timer); gesture.current = null }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => { removeEventListener('keydown', onKey); el.removeEventListener('wheel', onWheel) }
  }, [])

  // clicking the background (not a bubble, label or the rail, and not the end of a text selection) leaves
  const down = useRef<{ x: number; y: number } | null>(null)
  const onBackgroundClick = (e: React.MouseEvent) => {
    const d = down.current
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return
    if ((e.target as HTMLElement).closest('.bubble, .chat-bar, .blabel, .rail, button, a, .err, .loading, .composer, .pending, .sticky, .ask-btn, .ep-back')) return
    if (getSelection()?.toString()) return
    exit()
  }

  // ---- spine and branch wires (measured from the bubbles) -------------------------------------------
  const [marks, setMarks] = useState<{ id?: string; index: number; cy: number; top: number; h: number; left: number; right: number; hue: string }[]>([])
  const [slots, setSlots] = useState<{ index: number; top: number; left: number }[]>([])     // "branch here" prompts
  const [blines, setBlines] = useState<{ id: string; index: number; top: number; left: number; h: number; spawn: boolean }[]>([])   // branches, inline
  const [colRight, setColRight] = useState(0)
  // ---- sticky notes (§3.1): a passage selected, a side question beside it ---------------------------
  // open: asked here, maybe not sent yet (kept as drafts); kept: branches made from a sticky note
  const [notes, setNotes] = useState<{ key: string; turn: string; index: number; quote: string; y?: number; kind?: NoteKind }[]>(() => {
    const qs = stickyQuotes.all()
    return Object.entries(qs).flatMap(([key, q]) => {
      const i = bubbles.findIndex(b => (b.turn?.id ?? b.key) === q.turn)
      return i >= 0 ? [{ key, turn: q.turn, index: i, quote: q.quote, kind: q.kind }] : []
    })
  })
  useEffect(() => {                                    // (the path arrives after the first render)
    const qs = stickyQuotes.all()
    setNotes(prev => {
      const have = new Set(prev.map(n => n.key))
      const more = Object.entries(qs).flatMap(([key, q]) => {
        const i = bubbles.findIndex(b => (b.turn?.id ?? b.key) === q.turn)
        return i >= 0 && !have.has(key) ? [{ key, turn: q.turn, index: i, quote: q.quote, kind: q.kind }] : []
      })
      // the path may have changed (a note inserted above, a turn deleted): each note stays at its turn
      const moved = prev.map(n => { const i = bubbles.findIndex(b => (b.turn?.id ?? b.key) === n.turn); return i === n.index ? n : { ...n, index: i } }).filter(n => n.index >= 0)
      const same = moved.length === prev.length && moved.every((n, k) => n === prev[k])
      return more.length || !same ? [...moved, ...more] : prev
    })
  }, [bubbles])
  const kept = useMemo(() => shown.flatMap((b, k) => (b.turn ? kids.get(b.turn.id) ?? [] : [])
    .filter(t => t.sticky && !t.sticky.dismissed).map(t => ({ t, index: first + k }))), [shown, kids, first])
  // the passages asked or noted about stay highlighted (yellow: asked; green: a note)
  const hlRanges = useRef(new Map<string, Range>())
  // zen mode hides the wires; the tether of a passage under the mouse comes back
  const [hoverNote, setHoverNote] = useState<string | null>(null)
  const onZenMove = (e: React.MouseEvent) => {
    if (!zen) return
    let hit: string | null = null
    for (const [id, r] of hlRanges.current) if ([...r.getClientRects()].some(q => e.clientX >= q.left && e.clientX <= q.right && e.clientY >= q.top - 2 && e.clientY <= q.bottom + 2)) { hit = id; break }
    if (!hit) hit = (e.target as HTMLElement).closest?.('.sticky')?.getAttribute('data-id') ?? null
    setHoverNote(h => (h === hit ? h : hit))
  }
  useEffect(() => {
    const c = content.current
    if (!c) return
    const t = setTimeout(() => {
      const el = (i: number) => c.querySelector(`.bubble[data-index="${i}"]`) as HTMLElement | null
      hlRanges.current = highlight([...notes.map(n => ({ i: n.index, quote: n.quote, kind: n.kind ?? 'ask' as NoteKind, id: n.key })),
                 ...kept.map(k => ({ i: k.index, quote: k.t.sticky!.quote, kind: k.t.sticky!.kind ?? 'ask' as NoteKind, id: k.t.id }))]
        .flatMap(p => { const e = el(p.i); return e ? [{ el: e, quote: p.quote, kind: p.kind, id: p.id }] : [] }))
    }, 80)
    return () => clearTimeout(t)
  }, [notes, kept, shown, live])                    // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { highlight([]) }, [])
  useEffect(() => setNoteSide(notes.length + kept.length > 0), [notes.length, kept.length])

  const [editing, setEditing] = useState<EditOpen | null>(null)
  // an edit is made in place, in the message (SPEC §2.4): saved, it is a new branch (or, for what the
  // user wrote, the same node rewritten); null: cancelled
  const editingCtx = useMemo(() => (editing ? { e: editing, done: (turn?: string | null) => {
    setEditing(null)
    if (turn) onSent(turn); else if (turn === undefined) reload()
  } } : null), [editing])                            // eslint-disable-line react-hooks/exhaustive-deps
  const editPrompt = (index: number, text: string) => {
    if (index < 1 || pending) return
    const prev = bubbles[index - 1], key = prev.turn?.id ?? prev.key
    const had = drafts.get(key)?.text.trim()
    drafts.save(key, key, had && had !== text ? `${had}\n\n${text}` : text, modelOf(bubbles[index]) ?? modelOf(prev) ?? '')
    setOpened(o => new Set(o).add(key))
    setTimeout(() => content.current?.querySelector(`.composer-slot.mid[data-after="${index - 1}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60)
  }
  const [ask, setAsk] = useState<{ index: number; quote: string; x: number; y: number } | null>(null)
  const openNote = (index: number, quote: string, y?: number, kind: NoteKind = 'ask') => {
    const b = bubbles[index], turnKey = b.turn?.id ?? b.key
    const key = `sticky:${turnKey}:${kind}:${hash(quote)}`
    stickyQuotes.set(key, { turn: turnKey, quote, kind })
    setNotes(n => (n.some(x => x.key === key) ? n : [...n, { key, turn: turnKey, index, quote, y, kind }]))
    setAsk(null)
    getSelection()?.removeAllRanges()
  }
  const selected = () => {
    const sel = getSelection()
    const q = sel?.toString().trim()
    if (!sel || !q || !sel.rangeCount) return null
    const r = sel.getRangeAt(0)
    const a = (r.commonAncestorContainer instanceof Element ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement)
    const bubble = a?.closest('.bubble') as HTMLElement | null
    if (!bubble || !content.current?.contains(bubble) || a?.closest('.composer, .sticky')) return null
    return { index: Number(bubble.dataset.index), quote: q.slice(0, 2000), rect: r.getBoundingClientRect() }
  }
  const askRef = useRef<(kind: NoteKind) => boolean>(() => false)
  askRef.current = kind => {
    const s = selected(), c = content.current
    if (!s || !c) return false
    openNote(s.index, s.quote, s.rect.top - c.getBoundingClientRect().top, kind)
    return true
  }
  // ---- a node's ⋯ menu: a new note from it, copy it (linked, or its content), delete it -------------
  /** after a node changed in place: the graph, and this path again */
  const reload = async () => { await onRefresh(); setAttempt(a => a + 1) }
  const [deleting, setDeleting] = useState<Map<string, number>>(new Map())
  const deletingRef = useRef(deleting); deletingRef.current = deleting
  const ops: NodeOps = {
    newFrom: async n => {
      try {
        const run = await newChat({ cwd: '', text: textOf(n), model: EDITOR, content: n.content, doc, from: { tree: n.tree, node: n.id } })
        runEvents(run, e => { if (e.type === 'pt_done' && e.turn) onSent(e.turn) })
      } catch (e) { setError((e as Error).message) }
    },
    copyRef: (n, t) => {
      const text = textOf(n)
      localStorage.setItem(CLIP, JSON.stringify({ text, content: n.content, ref: { tree: n.tree, node: n.id, turn: t } }))
      navigator.clipboard?.writeText(text).catch(() => {})
    },
    copyContent: n => { localStorage.removeItem(CLIP); navigator.clipboard?.writeText(textOf(n)).catch(() => {}) },
    del: n => {
      const t = window.setTimeout(async () => {
        try {
          await deleteNode({ tree: n.tree, node: n.id })
          // the end of this path is gone (a branch's only note, say): back to where it came from, at the
          // turn it started from; a tree of its own: back to the explorer
          if (n.id === nodesRef.current?.at(-1)?.id || n.id === turn.last) {
            const p = n.parents[0], g = p ? await getGraph() : null
            const t = g?.turns.find(x => (x.group === n.tree || x.tree === n.tree) && (x.last === p || x.first === p))
            if (t) onSent(t.id); else { await onRefresh(); exitRef.current() }
            return
          }
          await reload()
        } catch (e) { setError((e as Error).message) }
        setDeleting(d => { const m = new Map(d); m.delete(n.id); return m })
      }, 5000)
      setDeleting(d => new Map(d).set(n.id, t))
    },
    undo: id => {
      clearTimeout(deletingRef.current.get(id))
      setDeleting(d => { const m = new Map(d); m.delete(id); return m })
    },
    deleting: new Set(deleting.keys()),
    openRef: r => {
      const i = bubbles.findIndex(b => b.nodes.some(n => n.id === r.node && n.tree === r.tree))
      if (i >= 0) return jumpTo(i)
      const t = (r.turn && turnsById.get(r.turn)) || [...turnsById.values()].find(x => (x.tree === r.tree || x.group === r.tree) && x.first === r.node)
      if (t) onOpen(t, { mode, focus: r.node })
      else setError('the node this was copied from is not in the store any more')
    },
  }
  const opsRef = useRef(ops); opsRef.current = ops
  // the same object from render to render (its functions call the newest), new only when what is being
  // deleted changes: a new one each render would draw every bubble again, memoized or not
  const stableOps = useMemo<NodeOps>(() => ({
    newFrom: n => opsRef.current.newFrom(n), copyRef: (n, t) => opsRef.current.copyRef(n, t), copyContent: n => opsRef.current.copyContent(n),
    del: n => opsRef.current.del(n), undo: id => opsRef.current.undo(id), openRef: r => opsRef.current.openRef(r), deleting: ops.deleting,
  }), [deleting])                                    // eslint-disable-line react-hooks/exhaustive-deps
  const editPromptRef = useRef(editPrompt); editPromptRef.current = editPrompt
  const stableEditPrompt = useMemo(() => (index: number, text: string) => editPromptRef.current(index, text), [])
  // ⌘Z / ctrl-Z while a node is being deleted: it stays
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const last = [...deletingRef.current.keys()].at(-1)
      if (!last || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.code !== 'KeyZ' || (e.target as HTMLElement)?.closest?.('input, textarea, .cm-editor')) return
      e.preventDefault(); opsRef.current.undo(last)
    }
    addEventListener('keydown', k)
    return () => removeEventListener('keydown', k)
  }, [])
  // pasting a node copied with its link (⋯ → copy (hyperlinked)): below the turn on screen. In a document or
  // among notes it goes in between; after an agent's turn it is a branch (the end: it continues the chat)
  const pasteRef = useRef<(clip: { content: Block[]; ref: Ref }) => void>(() => {})
  pasteRef.current = async clip => {
    const i = cur.i, b = bubbles[i], next = bubbles[i + 1]
    if (!b || pending) return
    const after = b.nodes.at(-1)!, first = next?.nodes[0]
    const between = !!first && (doc || mine(after) || mine(first))
    try {
      const r = await insertNode({ tree: after.tree, after: after.id, before: between ? first.id : undefined, content: clip.content, ref: clip.ref })
      if (!next && r.turn) onSent(r.turn)
      else await reload()
    } catch (e) { setError((e as Error).message) }
  }
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, .cm-editor, [contenteditable="true"]')) return
      let clip: { text: string; content: Block[]; ref: Ref } | null = null
      try { clip = JSON.parse(localStorage.getItem(CLIP) ?? 'null') } catch { /* none */ }
      const text = e.clipboardData?.getData('text/plain') ?? ''
      if (!clip?.ref || (text && text !== clip.text)) return          // something else was copied since
      e.preventDefault()
      pasteRef.current(clip)
    }
    addEventListener('paste', onPaste)
    return () => removeEventListener('paste', onPaste)
  }, [])

  const onMouseUp = () => requestAnimationFrame(() => {
    const s = selected(), c = content.current
    if (!s || !c) { setAsk(null); return }
    const o = c.getBoundingClientRect()
    setAsk({ index: s.index, quote: s.quote, x: s.rect.right - o.left, y: s.rect.top - o.top })
  })

  useLayoutEffect(() => {
    const c = content.current
    if (!c) return
    const measure = () => {
      const o = c.getBoundingClientRect()
      const next = [...c.querySelectorAll<HTMLElement>('.bubble[data-index]')].map(b => {
        const r = b.getBoundingClientRect()
        return { id: b.dataset.turn, index: Number(b.dataset.index), cy: Math.round(r.top - o.top + r.height / 2), top: Math.round(r.top - o.top), h: Math.round(r.height), left: Math.round(r.left - o.left), right: Math.round(r.right - o.left), hue: b.dataset.hue ?? 'other' }
      })
      setMarks(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      const sl = [...c.querySelectorAll<HTMLElement>('.composer-slot.mid')].map(e => {
        const r = e.getBoundingClientRect()
        return { index: Number(e.dataset.after), top: Math.round(r.top - o.top), left: Math.round(r.left - o.left) }
      })
      setSlots(prev => (JSON.stringify(prev) === JSON.stringify(sl) ? prev : sl))
      const bl = [...c.querySelectorAll<HTMLElement>('.bline[data-id]')].map(e => {
        const r = e.getBoundingClientRect()
        return { id: e.dataset.id!, index: Number(e.dataset.after), top: Math.round(r.top - o.top), left: Math.round(r.left - o.left), h: Math.round(r.height), spawn: e.classList.contains('spawn') }
      })
      setBlines(prev => (JSON.stringify(prev) === JSON.stringify(bl) ? prev : bl))
      const cr = col.current ? Math.round(col.current.getBoundingClientRect().right - o.left) : 0
      setColRight(prev => (prev === cr ? prev : cr))
      // notes: level with their passage, stacked without overlapping
      const want = [...c.querySelectorAll<HTMLElement>('.sticky[data-id]')].map(e => {
        const b = c.querySelector<HTMLElement>(`.bubble[data-index="${e.dataset.index}"]`)
        // its turn folded to a line by a search: the note is a line too, level with it (its passage's
        // text is laid out past the line's clipped edge, so it can't be the anchor)
        const miss = !!b?.classList.contains('miss')
        e.toggleAttribute('data-miss', miss)
        const anchor = b ? (miss ? b.getBoundingClientRect().top : anchorY(b, e.dataset.quote ?? '')) - o.top : 0
        return { id: e.dataset.id!, anchor: Math.round(anchor), h: e.offsetHeight, miss }
      }).sort((a, b) => a.anchor - b.anchor)
      let floor = -Infinity
      const placed = want.map(w => { const top = Math.max(w.anchor - (w.miss ? 0 : 14), floor); floor = top + w.h + (w.miss ? 4 : 10); return { id: w.id, top: Math.round(top), anchor: w.anchor + (w.miss ? 3 : 0) } })
      setNoteAt(prev => (JSON.stringify(prev) === JSON.stringify(placed) ? prev : placed))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(c)
    c.querySelectorAll('.sticky').forEach(e => ro.observe(e))
    return () => ro.disconnect()
  }, [shown, notes, kept, opened, allDrafts, kids, zoom, W])

  // ---- timeline for the git sidebar: a time's y is between the rules of the turns around it ----------
  const marksRef = useRef(marks); marksRef.current = marks
  const bubblesRef = useRef(bubbles); bubblesRef.current = bubbles
  const curRef = useRef(cur); curRef.current = cur
  const timeSubs = useRef(new Set<() => void>())
  const timeVersion = useRef(0)
  useEffect(() => { timeVersion.current++; timeSubs.current.forEach(f => f()) }, [marks])
  useEffect(() => {
    const s = scroller.current
    if (!onTimeApi || !s) return
    const pts = () => marksRef.current.flatMap(m => {
      const b = bubblesRef.current[m.index], t = Date.parse(b?.nodes[0]?.ts ?? '')
      return b && !isNaN(t) ? [{ y: m.top + 21, bottom: m.top + m.h, t, end: Date.parse(b.turn?.last_ts ?? b.nodes.at(-1)!.ts) || t }] : []
    })
    const timeY = (ts: string) => {
      const t = Date.parse(ts), P = pts()
      if (!P.length || isNaN(t) || t < P[0].t) return undefined
      for (let i = 0; i < P.length; i++) {
        const a = P[i], b = P[i + 1]
        if (b && t < b.t) return a.y + (b.y - a.y) * (t - a.t) / Math.max(1, b.t - a.t)
        if (!b) return t <= a.end ? a.y + (a.bottom - a.y) * (t - a.t) / Math.max(1, a.end - a.t) : undefined
      }
      return undefined
    }
    const on = () => timeSubs.current.forEach(f => f())
    s.addEventListener('scroll', on, { passive: true })
    onTimeApi({
      focus: () => null, rectOf: () => null, animate: () => Promise.resolve(), centre: () => ({ z: 1, cx: 0, cy: 0 }),
      timeY, timeRank: ts => { const y = timeY(ts); return y === undefined ? undefined : Math.floor(y / 22) },
      view: () => ({ x: 0, y: s.scrollTop, z: 1, top: s.getBoundingClientRect().top + (content.current?.offsetTop ?? 0), version: timeVersion.current }),
      listen: f => { timeSubs.current.add(f); return () => { timeSubs.current.delete(f) } },
      panBy: (_dx, dy) => { s.scrollTop += dy },
      middle: () => bubblesRef.current[curRef.current.i]?.turn?.id,
    })
    return () => { s.removeEventListener('scroll', on); onTimeApi(null) }
  }, [onTimeApi])

  // ---- the chat's end: its prompt, and commands put above it by a Run button ---------------------
  const endKey = bubbles.length ? bubbles[lastIdx].turn?.id ?? bubbles[lastIdx].key : ''
  const lastEnd = useRef('')
  // the chat went on: what is being written at its end goes along (it is not a branch from the turn it was begun under)
  useLayoutEffect(() => {
    const was = lastEnd.current
    lastEnd.current = endKey
    if (!was || !endKey || was === endKey || opened.has(was) || !bubbles.some(b => (b.turn?.id ?? b.key) === was)) return
    const lead = !drafts.get(was)
    drafts.move(was, endKey)
    setRuns(rs => rs.slice(lead ? 1 : 0).map(k => k.replace(was, endKey)))
    if (lead && drafts.get(endKey)) setComposerGen(n => n + 1)
  }, [endKey])                                       // eslint-disable-line react-hooks/exhaustive-deps
  const [runs, setRuns] = useState<string[]>([])     // the commands above the prompt, by their draft's key
  const cmds = endKey ? [...new Set([...runs, ...Object.keys(allDrafts).filter(k => k.startsWith(`${endKey}#`))])].filter(k => k.startsWith(`${endKey}#`)).sort() : []
  const picked = picks()[turn.group]
  const lastAgent = bubbles.findLast(b => b.turn?.agent)
  const endAgent = picked?.agent ?? (lastAgent && modelOf({ nodes: lastAgent.nodes.filter(n => n.role === 'assistant') }))
  const endModel = doc ? EDITOR : picked?.model ?? (bubbles.length ? modelOf(bubbles[lastIdx]) : undefined)
  const [focusGen, setFocusGen] = useState(-1)
  const runRef = useRef<(src: string) => void>(() => {})
  runRef.current = src => {
    if (!endKey || !src) return
    if (!picked && endModel) setPick(turn.group, endModel)   // (the shell is for this one command: the prompt goes back after it)
    let key = endKey
    if (drafts.get(endKey)?.text.trim()) { key = `${endKey}#${Date.now()}`; setRuns(r => [...r, key]) }
    drafts.save(key, endKey, src, SHELL)
    if (key === endKey) { setFocusGen(composerGen + 1); setComposerGen(composerGen + 1) }
    setTimeout(() => {
      const els = content.current?.querySelectorAll('.composer-slot.end .composer, .composer-slot.run .composer') ?? []
      const el = (key === endKey ? els[els.length - 1] : els[els.length - 2]) as HTMLElement | undefined
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      ;(el?.querySelector('.cm-content') as HTMLElement | null)?.focus({ preventScroll: true })
    }, 60)
  }
  const runCmd = useMemo(() => (src: string) => runRef.current(src), [])
  const endSend = (key: string, t: string, m: string[], br: boolean) => {
    const gone = () => { drafts.remove(key); setRuns(r => r.filter(k => k !== key)); if (key === endKey) setComposerGen(n => n + 1) }
    if ((pending && !failed && !pending.settle) || working) {   // a turn is running: this goes after it
      setQueued(q => [...q, { text: t, models: m, branch: br || !!forking }])
      return gone()
    }
    setPending(null)                                 // (a failed one's error gives way to the new prompt)
    send(lastIdx, t, m, br || !!forking, key)
    gone()                                           // the field stays, emptied (the prompt is shown above it; back in it if the send fails)
  }
  // whose chat it is: the model answering most of it, of the agent it began with; replies of any other say so
  const mainLabel = useMemo(() => {
    const ag = bubbles.find(b => b.turn?.agent)?.turn!.agent, n = new Map<string, number>()
    for (const b of bubbles) if (b.turn?.agent && b.turn.agent === ag) { const l = modelBadge(replyModel(b))?.label; if (l) n.set(l, (n.get(l) ?? 0) + 1) }
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]
  }, [bubbles])
  const tagOf = (model?: string) => { const l = modelBadge(model)?.label; return l && mainLabel && l !== mainLabel ? model : undefined }

  const onPath = new Set(shown.map(b => b.turn?.id))
  // timeline: a rule behind each turn, level with its first line, with its time at the left edge
  const RULE_DY = 21
  const rules = settings.timeline ? marks.flatMap(m => { const b = bubbles[m.index]; return b ? [{ y: m.top + RULE_DY, ts: b.nodes[0].ts, key: b.key }] : [] }) : []
  // the models of this chat, in the title (not on each turn)
  // (and a shell's commands, or notes written in the editor, as their own kinds)
  const models = [...new Map(bubbles.flatMap(b => b.nodes).flatMap(n => {
    const x = n.actor?.agent === 'shell' ? { label: 'shell', hue: 'shell' } : n.actor?.agent === 'editor' && !doc ? { label: 'note', hue: 'note' }
      : modelBadge(n.actor?.model && n.actor.model !== '<synthetic>' ? n.actor.model : undefined)
    return x ? [[x.label, x] as const] : []
  })).values()]
  const spineX = (marks[0]?.left ?? 0) - 26
  const sizes = new Map<string, number>()
  const size = (t: Turn): number => {
    let n = sizes.get(t.id)
    if (n === undefined) { sizes.set(t.id, 0); n = 1 + (kids.get(t.id) ?? []).reduce((a, k) => a + size(k), 0); sizes.set(t.id, n) }
    return n
  }
  const rank = (a: Turn, b: Turn) => +!!a.spawn - +!!b.spawn || size(b) - size(a) || (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1)
  // each turn's branches not on this path: ranked as the canvas ranks a fork's children (the one with most
  // descendants carries on its lane; ties: the earliest), the ones before this view's are the line it
  // branched off (`forks`); the others were made from it (`inline`)
  const forks = new Map<number, Turn[]>(), inline = new Map<number, Turn[]>()
  shown.forEach((b, k) => {
    const i = first + k, next = bubbles[i + 1]?.turn
    const bs = (b.turn ? kids.get(b.turn.id) ?? [] : []).filter(x => !onPath.has(x.id) && (settings.subagents || !x.spawn || x.check) && (settings.checks || !x.check) && !(x.sticky && !x.sticky.dismissed))
    const f = bs.filter(x => !!next && rank(x, next) < 0)
    if (f.length) forks.set(i, f)
    const o = bs.filter(x => !f.includes(x))
    if (o.length) inline.set(i, o)
  })
  const wires: React.ReactNode[] = [], labels: React.ReactNode[] = []
  if (marks.length) {
    wires.push(<path key="spine" className="spine" d={`M${spineX},${marks[0].cy}V${marks.at(-1)!.cy}`} />)
    marks.forEach((m, i) => {
      wires.push(<circle key={`d${i}`} className={`dot ${m.hue}`} cx={spineX} cy={m.cy} r={6} />)
      // where this view left the line it branched off: a wire off the screen to the left (its title on
      // hover; a click goes back to that line, at this turn)
      ;(forks.get(m.index) ?? []).forEach((k, j) => {
        const y = m.cy + 18 + j * 14, d = `M${spineX},${m.cy}C${spineX - 30},${m.cy} ${spineX - 40},${y} -20,${y}`
        const fork = bubbles[m.index]?.turn
        wires.push(<g key={`f${k.id}`} className="fork-out" onClick={() => onOpen(k, { mode, focus: fork?.last ?? k.first })}>
          <title>{`branched off from: ${k.title || '(empty)'}`}</title>
          <path className={`wire${k.spawn ? ' spawn' : ' branch'}`} d={d} /><path className="hit" d={d} /></g>)
      })
    })
  }
  // branches made from this view: a headline between the turns, indented, off the spine
  for (const bl of blines) {
    const m = marks.find(x => x.index === bl.index)
    if (!m) continue
    const y = bl.top + bl.h / 2, r = 14
    wires.push(<path key={`bl${bl.id}`} className={`wire${bl.spawn ? ' spawn' : ' branch'}`} d={`M${spineX},${m.cy}V${y - r}Q${spineX},${y} ${spineX + r},${y}H${bl.left}`} />)
  }

  // a "branch here" prompt leaves the spine at its turn, like the branch it will make
  for (const sl of slots) {
    const m = marks.find(x => x.index === sl.index)
    if (!m) continue
    const y = sl.top + 24, r = 14
    wires.push(<path key={`slot${sl.index}`} className="wire branch pending" d={`M${spineX},${m.cy}V${y - r}Q${spineX},${y} ${spineX + r},${y}H${sl.left}`} />)
  }
  // sticky notes hang off their passage: a node on the page's right edge, level with the passage, and a
  // tether from it out to the note (not from the spine, under the page)
  const under: React.ReactNode[] = [], noteDots: React.ReactNode[] = []
  const noteX = colRight + NOTE_GAP
  const place = (id: string, y?: number): React.CSSProperties => {
    const a = noteAt.find(x => x.id === id)
    return { left: noteX, top: a?.top ?? (y ?? 0) - 14, visibility: a || y !== undefined ? 'visible' : 'hidden' }
  }
  for (const na of noteAt) {
    const idx = [...notes.map(n => ({ id: n.key, index: n.index })), ...kept.map(k => ({ id: k.t.id, index: k.index }))].find(n => n.id === na.id)?.index
    const m = marks.find(x => x.index === idx)
    if (!m) continue
    const y = na.top + 20, x0 = m.right, y0 = Math.min(Math.max(na.anchor + 9, m.top + 8), m.top + m.h - 8), k = Math.max(12, (noteX - x0) / 2)
    under.push(<path key={`n${na.id}`} className={`wire tether${hoverNote === na.id ? ' on' : ''}`} d={`M${x0},${y0}C${x0 + k},${y0} ${noteX - k},${y} ${noteX},${y}`} />)
    noteDots.push(<span key={`nd${na.id}`} className={`note-dot${hoverNote === na.id ? ' on' : ''}`} style={{ left: x0, top: y0 }} />)
  }

  // full screen: the title bar stays at the size of the window's other controls, over the column (not in
  // its zoom); a gesture moves it along (step)
  const inBar = mode === 'full' && !!barSlot
  // (full screen and half alike: the bar floats at the pane's top, the same height in both halves of a split)
  const floatBar = !!W && !inBar
  const bar = (
    <div ref={barRef} className={`chat-bar${floatBar ? ' float' : ''}${inBar ? ` inbar phase-${phase}` : ''}`} style={floatBar ? { left: colLeft, width: V } : undefined}>
      {fresh
        ? <span className="chat-title fresh">{fresh.doc ? 'New note in' : 'New chat in'}
            <input value={folder} spellCheck={false} onChange={e => setFolder(e.target.value)} title="The folder it works in (made if it doesn't exist)" /></span>
        : renaming !== null
          ? <input className="chat-title edit" autoFocus value={renaming} size={Math.min(80, Math.max(16, renaming.length + 2))} spellCheck={false} onChange={e => setRenaming(e.target.value)}
              onFocus={e => e.currentTarget.select()} onBlur={saveTitle}
              onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { setRenaming(null) } }} />
          : <span className="chat-title" title="Double-click to rename" onDoubleClick={() => setRenaming(shownTitle ?? '')}>{shownTitle}</span>}
      {!fresh && <button className="reveal" title="Show its file in the file manager" onClick={() => revealFile(turn.group).catch(() => {})}>{REVEAL}</button>}
      {models.map(m => <span key={m.label} className={`badge ${m.hue}`}>{m.label}</span>)}
      {mode === 'full'
        ? <button title="Open beside the canvas" onClick={() => onOpen(turn, { mode: 'half' })}>◧</button>
        : <button title="Full screen" onClick={() => onOpen(turn, { mode: 'full' })}>⤢</button>}
      <button title="Back to the tree (Esc, pinch out, or click the background)" onClick={exit}>✕</button>
    </div>
  )
  const ghostStyle = ghost && { left: ghost.left, top: ghost.top, width: ghost.width, height: ghost.height }
  return (
    <div ref={root} className={`chatview ${mode} phase-${phase}${zen ? ' zen' : ''}`} onMouseMove={zen ? onZenMove : undefined}
      onPointerDown={e => { down.current = { x: e.clientX, y: e.clientY } }} onClick={onBackgroundClick}>
      {ghostStyle && <div className="ghost" style={ghostStyle} />}
      {floatBar && bar}
      {inBar && createPortal(bar, barSlot!)}
      <div ref={scroller} className="chat-scroll">
        <div ref={content} className="chat-content" onMouseUp={onMouseUp}>
          {rules.map(r => <div key={r.key} className="trule" style={{ top: r.y }}><span>{when(r.ts)}</span></div>)}
          <svg className="chat-wires under" width={1} height={1}>{under}</svg>
          <PdfNav.Provider value={pdfNav}><Ops.Provider value={stableOps}><EditOpener.Provider value={setEditing}><Editing.Provider value={editingCtx}><PromptEditor.Provider value={stableEditPrompt}><RunCtx.Provider value={doc ? null : runCmd}>
          <div ref={col} className="chat-col" style={colStyle}>
            {W || inBar ? <div className="chat-bar-space" style={{ height: 50 / Math.max(zMin, zoom.z) }} /> : bar}
            {error && <div className="err">{error} <button onClick={() => setAttempt(a => a + 1)}>Retry</button></div>}
            {!nodes && !error && <div className="loading">loading…</div>}
            {fork && first === forkAt && <ForkFrom parent={turnsById.get(fork.parent)} titleOf={titleOf}
              onOpen={p => onOpen(p, { mode, focus: p.first })} onSplit={onSplit && (p => onSplit(p, p.first))} />}
            {shown.map((b, k) => {
              const i = first + k
              if (pending && !pending.settle && pending.upto !== undefined && i >= pending.upto) return null
              const fold: 'folded' | 'expanded' | undefined = b.turn?.kind === 'compact' && i > 0 && !settings.expandCompacted
                ? (i === first ? 'folded' : 'expanded') : undefined
              const key = b.turn?.id ?? b.key
              const midDraft = i < lastIdx && !pending && (opened.has(key) || !!allDrafts[key])
              return (
                <Fragment key={b.key}>
                  <TurnBubble b={b} index={i} current={i === targetIdx} focus={target} live={live.has(b.key)} doc={doc} foldWork={settings.foldWork} tag={doc ? undefined : tagOf(replyModel(b))}
                    leaving={!!pending && i > pending.after && cut === null}
                    fold={fold} onFold={() => setStart(fold === 'folded' ? compactBefore(i - 1) : i)}
                    onBranch={i < lastIdx && !pending ? () => setOpened(o => new Set(o).add(key)) : undefined}
                    miss={!!findIdx && !findIdx.includes(i) && !reveal.has(i)} onReveal={() => setReveal(r => new Set(r).add(i))} />
                  {inline.get(i)?.map(k => <div key={k.id} className="bline-row"><button className={`bline${k.spawn ? ' spawn' : ''}`} data-id={k.id} data-after={i}
                    title={k.spawn ? SPAWN_TITLE[k.spawn] : 'a branch from this turn: open it'} onClick={e => { e.stopPropagation(); onOpen(k, { mode, focus: k.first }) }}>
                    <span className="glyph">{k.spawn ? '↲' : '⑂'}</span><span className="bl-title">{k.title || '(empty)'}</span>
                    {(() => { const x = modelBadge(k.models?.[0]); return x && <span className={`badge ${x.hue}`}>{x.label}</span> })()}
                  </button>{besides && <button className="bl-split" title="Open beside: in the other half of the screen" onClick={e => { e.stopPropagation(); besides(k, k.first) }}>◫</button>}</div>)}
                  {midDraft && <div className="composer-slot mid" data-after={i}>
                    <Composer draftKey={key} defaultModel={doc ? EDITOR : modelOf(b)} atEnd={false} dismissable autoFocus={opened.has(key)} lang={docLang} at={atOf(i)} history={shellHist}
                      onSend={(t, m, br) => (doc && m.length === 1 && m[0] === EDITOR ? insert(i, t) : send(i, t, m, br))}
                      onDismiss={() => setOpened(o => { const n = new Set(o); n.delete(key); return n })} />
                  </div>}
                </Fragment>
              )
            })}
            {pending && <div className={`pending${pending.runs.length > 1 ? ' several' : ''}`}>
              {/* drawn as a finished turn is (the prompt's card, then the reply's), so nothing moves when it lands */}
              {pending.runs[0]?.model === 'shell' ? pending.runs.slice(0, 1).map(r => <div key="sh" className="bubble"><div className="bpart bare">
                {/* a command: its one black box from the start, the output coming into it */}
                <div className="msg shell"><div className="shell-run">
                  <div className="sh-line"><ShellPrompt text={fresh ? cachedPrompt(undefined, fresh.dir) : cachedPrompt(atOf(pending.after))} /><pre className="sh-cmd">{pending.prompt}</pre></div>
                  {r.live.out.length > 0 && <pre className="sh-out"><Ansi text={r.live.out.join('\n').replace(/\n$/, '')} /></pre>}</div></div>
                <CardCopy title="Copy the command and its output so far" get={() => [`$ ${pending.prompt}`, ...r.live.out].join('\n')} /></div>
                {!r.done && !r.error && <div className="sh-wait"><span className="typing"><span /><span /><span /></span>running
                  {r.run && <button className="stop-run" title="Stop the command" onClick={() => { stopRun(r.run!).catch(e => setError((e as Error).message)) }}>■ Stop</button>}</div>}
                {r.error && <div className="err">{r.error}</div>}
              </div>) : <>
              <div className="bubble sent"><div className="bpart prompt">
                <div className="msg user"><Md text={pending.prompt} /></div><CardCopy title="Copy the prompt" get={() => pending.prompt} /></div></div>
              <div className="replies">{pending.runs.map(r => <div key={r.model} className="bubble reply"><div className="bpart">
                {(pending.runs.length > 1 || tagOf(r.model)) && <div className="bubble-head"><span className={`badge ${modelBadge(r.model)?.hue ?? 'other'}`}>{modelBadge(r.model)?.label ?? r.model}</span></div>}
                {!(r.error && r.done && !r.live.out.length && !r.live.partial && !r.live.steps.length) && <LiveView l={r.live} done={r.done || !!r.error}
                  onStop={r.run && !r.done ? () => { stopRun(r.run!).catch(e => setError((e as Error).message)) } : undefined} />}
                {r.error && <div className="err">{r.error}</div>}
                <CardCopy title="Copy the reply so far" get={() => liveText(r.live)} />
              </div></div>)}</div></>}
            </div>}
            {working && !pending && bubbles.length > 0 && <div className="live-status working agent-working">
              <span className="typing"><span /><span /><span /></span>
              Codex is {working.what}{working.since ? ` · ${Math.max(0, Math.round((Date.now() - Date.parse(working.since)) / 1000))} s` : ''}
              <span className="hint">(your next message waits for it)</span>
            </div>}
            {stopped && !pending && bubbles.length > 0 && <div className="stopped-turn">
              <span>⚠ {stopped.stuck ? 'Codex has been silent since' : 'Codex stopped before finishing this turn, at'} {new Date(stopped.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}: {stopped.stuck ? 'its run looks stuck (its connection drops when the computer sleeps).' : 'its process ended, as when the computer sleeps or the server restarts.'}</span>
              <button title={stopped.stuck ? 'Stop the stuck run, then carry on' : 'Carry on from where it stopped'} onClick={async () => {
                if (stopped.stuck) await fetch(`/api/codexstate?tree=${encodeURIComponent(lastTree!)}&stop=1`).catch(() => {})
                send(lastIdx, 'Your last turn was cut off before it finished. Carry on from where you stopped.', [modelOf(bubbles[lastIdx]) ?? 'codex/default'], false)
              }}>Resume</button>
            </div>}
            {((pending && !failed) || working) && queued.map((q, k) => <div key={k} className="bubble sent queued">
              <div className="bubble-head"><span className="ts">queued · sent when this turn ends</span>
                <button className="unqueue" title="Take it out of the queue (back into the field)" onClick={() => {
                  setQueued(qs => qs.filter((_, j) => j !== k))
                  const dk = bubbles[lastIdx].turn?.id ?? bubbles[lastIdx].key, had = drafts.get(dk)?.text
                  drafts.save(dk, dk, had ? `${had}\n\n${q.text}` : q.text, q.models[0]); setComposerGen(n => n + 1)
                }}>×</button></div>
              <div className={`msg user${q.models[0] === 'shell' ? ' shell' : ''}`}>{q.models[0] === 'shell' ? <pre>$ {q.text}</pre> : <Md text={q.text} />}</div></div>)}
            {fresh && <div className="composer-slot end fresh">
              {/* always here: while the first turn runs, what is sent waits for it (then goes to the new chat) */}
              <Composer key={composerGen} cwd={fresh.dir} draftKey={fresh.key} defaultModel={fresh.doc ? EDITOR : undefined} atEnd fresh autoFocus onSend={(t, m) => {
                if (pending && !failed) { setQueued(q => [...q, { text: t, models: m.slice(0, 1), branch: false }]); drafts.remove(fresh.key); setComposerGen(n => n + 1); return }
                setPending(null); startNew(t, m)
              }} />
            </div>}
            {nodes && cmds.map(k => <div key={k.slice(endKey.length)} className="composer-slot run">
              <Composer draftKey={k} defaultModel={SHELL} agentModel={endAgent} atEnd autoFocus single dismissable lang={docLang} at={atOf(lastIdx)} history={shellHist}
                onSend={(t, m, br) => endSend(k, t, m, br)} onDismiss={() => { drafts.remove(k); setRuns(r => r.filter(x => x !== k)) }} />
            </div>)}
            {nodes && bubbles.length > 0 && <div className="composer-slot end" data-index={bubbles.length}>
              <Composer key={composerGen} draftKey={endKey} defaultModel={endModel} agentModel={endAgent} onPick={doc ? undefined : m => setPick(turn.group, m)} atEnd autoFocus={compose || focusGen === composerGen} forceBranch={forking}
                lang={docLang} at={atOf(lastIdx)} history={shellHist} onSend={(t, m, br) => endSend(endKey, t, m, br)} />
            </div>}
          </div>
          </RunCtx.Provider></PromptEditor.Provider></Editing.Provider></EditOpener.Provider></Ops.Provider></PdfNav.Provider>
          <svg className="chat-wires" width={1} height={1}>{wires}</svg>
          {marks.length > 1 && <div ref={spineHit} className="spine-hit" title="Scroll here to step page by page (turn by turn)"
            style={{ left: spineX - 9, top: marks[0].cy - 12, height: marks.at(-1)!.cy - marks[0].cy + 24 }} />}
          {noteDots}
          {labels}
          {ask && <span className="ask-btn" style={{ left: Math.min(ask.x, colRight - 60), top: ask.y - 34 }} onMouseDown={e => e.preventDefault()}>
            <button title="Ask an agent about this passage (⌘⇧K)" onClick={() => openNote(ask.index, ask.quote, ask.y, 'ask')}>ask</button>
            <i />
            <button title="Annotate this passage: a markdown note beside it (⌘⇧L)" onClick={() => openNote(ask.index, ask.quote, ask.y, 'note')}>note</button>
          </span>}
          {notes.filter(n => n.index >= first && n.index < first + shown.length).map(n => {
            const b = bubbles[n.index], node = b.nodes.at(-1)!
            return <StickyNote key={n.key} id={n.key} index={n.index} quote={n.quote} kind={n.kind} style={place(n.key, n.y)} defaultModel={askModel(modelOf(b), settings.defaultNew)}
              send={{ tree: node.tree, node: node.id }}
              onClose={() => { stickyQuotes.remove(n.key); setNotes(ns => ns.filter(x => x.key !== n.key)) }}
              onMade={async t => { await setSticky(t, { quote: n.quote, kind: n.kind ?? 'ask' }); await onRefresh(); stickyQuotes.remove(n.key); drafts.remove(n.key); setNotes(ns => ns.filter(x => x.key !== n.key)) }} />
          })}
          {kept.map(({ t, index }) => (
            <StickyNote key={t.id} id={t.id} index={index} quote={t.sticky!.quote} kind={t.sticky!.kind} style={place(t.id)} made={t}
              onExpand={() => onOpen(t, { mode, focus: t.first })}
              onSplit={besides && (() => besides(t, t.first))}
              onEdited={reload}
              onClose={async () => { await setSticky(t.id, { dismissed: true }); await onRefresh() }} />
          ))}
        </div>
      </div>

      {away && !doc && <button className="to-end" title="To the end" style={{ left: W > 0 ? colLeft + V / 2 : '50%' }}
        onClick={e => { e.stopPropagation(); toEnd() }}>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3v10M3.5 8.5 8 13l4.5-4.5" /></svg>
      </button>}
      {W > 0 && railW > 0 && bubbles.length > 0 && <Rail w={railW - 20} over={overRail} zen={zen} settings={settings} bubbles={bubbles} cur={cur} first={first} from={forkAt} onJump={jumpTo}
        prompt={nodes && !fresh ? (allDrafts[bubbles[lastIdx].turn?.id ?? bubbles[lastIdx].key]?.text ?? '') : undefined} />}
    </div>
  )
}

/** The prompt rail: every turn of this chat (compacted ones too) as a small card, centred on the turn
 *  on screen. A wheel over it steps turn by turn, faster as you scroll faster; a click jumps there. */
/** A wheel that steps between turns (the minimap, the spine): one turn per 28 px of scroll; fast wheels
 *  step on from where the last step went, not from a scroll that has yet to catch up. */
function useWheelStep(cur: number, from: number, count: number, onJump: (i: number) => void) {
  const acc = useRef(0), aim = useRef({ i: 0, t: 0 })
  const live = useRef({ cur, from, count, onJump }); live.current = { cur, from, count, onJump }
  return useMemo(() => Object.assign((e: { deltaY: number; deltaMode: number; ctrlKey: boolean; metaKey: boolean }) => {
    if (e.ctrlKey || e.metaKey) return false
    const L = live.current
    acc.current += e.deltaY * (e.deltaMode ? 16 : 1)
    const n = Math.trunc(acc.current / 28)
    if (!n) return true
    acc.current -= n * 28
    const now = performance.now(), base = now - aim.current.t < 500 ? aim.current.i : L.cur
    const i = Math.max(L.from, Math.min(L.count - 1, base + n))
    aim.current = { i, t: now }
    L.onJump(i)
    return true
  }, { aim: (i: number) => { aim.current = { i, t: performance.now() } } }), [])
}

/** One line of the minimap: drawn again only when it changes (not as the turn on screen moves). */
const RailRow = memo(function RailRow({ b, i, isCur, folded, zen, settings, visW, pick }: { b: Bubble; i: number; isCur: boolean; folded: boolean; zen?: boolean; settings: Settings; visW: number; pick: (i: number) => void }) {
  const t = b.turn
  const hue = modelBadge(b.nodes.find(n => n.actor?.model && n.actor.model !== '<synthetic>')?.actor?.model)?.hue ?? 'other'
  const vis = t?.visuals ?? []
  // automated events (task notifications, slash commands): hidden, or a thin line whose title shows on hover
  const auto = t?.auto ? (settings.automated ? ' auto' : ' gone') : ''
  const big = !zen && settings.railVisuals && !auto && vis.find(v => settings.previews && settings[visualKind(v)])
  return (
    <div className={`ritem${isCur ? ' cur' : ''}${t?.kind === 'compact' ? ' compact' : ''}${folded ? ' folded' : ''}${auto}${big ? ' big' : ''}`}
      onClick={() => pick(i)} title={t?.title}>
      <span className={`rdot ${hue}`} />
      <span className="rtitle">{t?.kind === 'compact' ? 'context compacted' : t?.title || oneLine(b.nodes[0].content.map(x => (x.t === 'text' ? x.md : '')).join(' '), 120) || '…'}</span>
      {big ? <Preview className="rvis" vis={vis.filter(v => settings.previews && settings[visualKind(v)])} tree={t!.tree} width={visW + 30} />
        : !auto && vis.length > 0 && <span className="rthumbs">{vis.slice(0, 2).map((v, k) => v.k === 'image'
        ? <img key={k} src={blobUrl(v.blob, v.mime)} alt="" loading="lazy" />
        : <span key={k} className="rtile">{v.k === 'md' ? '📄' : v.k === 'widget' ? '◳' : v.k === 'eq' ? '∑' : '📎'}</span>)}</span>}
    </div>
  )
})

function Rail({ w, bubbles, cur, first, from = 0, onJump, dim, zen, over, settings, prompt }: { w?: number; bubbles: Bubble[]; cur: { i: number; f: number }; first: number; from?: number; onJump: (i: number) => void; dim?: boolean; zen?: boolean; over?: boolean; settings: Settings
  /** the prompt field at the chat's end (its draft): the last line, past the turns */
  prompt?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [shift, setShift] = useState(0)
  // the previews' real width (the rail narrows with the window): their heights are worked out for it, so
  // a page or an image fills its box instead of sitting in bars
  const [visW, setVisW] = useState(RAIL_VIS_W)
  useEffect(() => {
    const l = list.current
    if (!l) return
    const ro = new ResizeObserver(() => { const v = l.querySelector('.rvis') as HTMLElement | null; if (v?.clientWidth) setVisW(w => (Math.abs(w - v.clientWidth) > 1 ? v.clientWidth : w)) })
    ro.observe(l)
    return () => ro.disconnect()
  }, [])
  // tucked away to the right (zen, or the column zoomed into it) with just its lines' ends showing;
  // it slides back when the pointer comes near
  const hide = !!(zen || over)
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!hide) return
    let raf = 0, x = 0
    const check = () => {
      raf = 0
      const b = box.current, p = b?.offsetParent?.getBoundingClientRect()
      // out: only near the edge it hides at (its showing sliver), so text under where it would slide to
      // stays selectable; back in once the pointer leaves where it now is
      if (b && p) setNear(n => (n ? x > p.right - 12 - b.offsetWidth - 16 : x > p.right - 12 - 44))
    }
    const move = (e: MouseEvent) => { x = e.clientX; if (!raf) raf = requestAnimationFrame(check) }
    addEventListener('mousemove', move)
    return () => { removeEventListener('mousemove', move); cancelAnimationFrame(raf); setNear(false) }
  }, [hide])
  useLayoutEffect(() => {
    const b = box.current, l = list.current
    if (!b || !l) return
    const items = l.children as HTMLCollectionOf<HTMLElement>
    const a = items[cur.i - from], n = items[cur.i - from + 1]
    if (!a) return
    const c = a.offsetTop + a.offsetHeight / 2 + (n ? (n.offsetTop - a.offsetTop) * cur.f : 0)
    const H = b.clientHeight, LH = l.scrollHeight
    setShift(LH <= H ? 0 : Math.round(Math.max(H - LH - 12, Math.min(0, H / 2 - c))))   // whole pixels: thin lines stay crisp
  }, [cur, bubbles, from])
  const count = bubbles.length + (prompt !== undefined ? 1 : 0)
  const step = useWheelStep(cur.i, from, count, onJump)
  const onWheel = (e: React.WheelEvent) => { step(e) }
  const jumpRef = useRef(onJump); jumpRef.current = onJump
  const pick = useMemo(() => (i: number) => { step.aim(i); jumpRef.current(i) }, [step])
  return (
    <div ref={box} className={`rail${dim && !zen ? ' dim' : ''}${zen ? ' zen' : ''}${over ? ' over' : ''}${hide && !near ? ' peek' : ''}`} style={w && !zen && w < 200 ? { width: w } : undefined} onWheel={onWheel}>
      <div ref={list} className="rail-list" style={{ transform: `translateY(${shift}px)` }}>
        {bubbles.map((b, i) => i < from ? null       // a fork: from where it branched (its context is elsewhere)
          : <RailRow key={b.key} b={b} i={i} isCur={i === cur.i} folded={i < first} zen={zen} settings={settings} visW={visW} pick={pick} />)}
        {prompt !== undefined && <div className={`ritem rprompt${cur.i >= bubbles.length ? ' cur' : ''}`} onClick={() => pick(bubbles.length)} title="The prompt field">
          <span className="rdot" /><span className="rtitle">{oneLine(prompt, 120) || 'New prompt'}</span></div>}
      </div>
    </div>
  )
}

const MSG = <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
  <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" /></svg>

/** A pasted copy: a wire off its top to "(show in context)", which goes to where it was copied from. */
function RefLink({ r }: { r: Ref }) {
  const ops = useContext(Ops)
  return <button className="reflink" title="Where this was copied from" onClick={e => { e.stopPropagation(); ops?.openRef(r) }}>(show in context)</button>
}

const PLUS = <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M8 3v10M3 8h10" /></svg>

// (drawn again only when what it shows changes: scrolling, the minimap and a streaming reply redraw the
// chat around it many times a second, and a long chat's every bubble each time made both lag)
const TurnBubble = memo(TurnBubbleOf, (a, b) => a.b === b.b && a.index === b.index && a.current === b.current && a.focus === b.focus
  && a.live === b.live && a.leaving === b.leaving && a.fold === b.fold && !a.onBranch === !b.onBranch && a.miss === b.miss
  && a.doc === b.doc && a.foldWork === b.foldWork && a.tag === b.tag)
function TurnBubbleOf({ b, index, current, focus, live, leaving, fold, onFold, onBranch, miss, onReveal, doc, foldWork, tag }: {
  foldWork?: boolean
  /** the model that answered, when it is not the chat's own */
  tag?: string
  b: Bubble; index: number; current: boolean; focus: string; live: boolean; leaving: boolean; fold?: 'folded' | 'expanded'; onFold: () => void
  doc?: boolean
  onBranch?: () => void
  /** filtered out by the chat's search: a thin line (its title on hover) */
  miss?: boolean; onReveal?: () => void
}) {
  const t = b.turn
  const model = b.nodes.find(n => n.actor?.model && n.actor.model !== '<synthetic>')?.actor?.model
  const badge = modelBadge(model)
  const items = group(b.nodes, foldWork)
  // the prompt is a card of its own above the reply (a page, a note or a lone prompt is one card)
  const first = items[0]
  const page = b.nodes.some(n => n.content.some(c => c.t === 'page') || n.source?.adapter === 'script')
  const pdfPage = b.nodes.flatMap(n => n.content).find((c): c is Extract<typeof c, { t: 'page' }> => c.t === 'page' && /\.pdf$/i.test(c.path))
  const split = !page && items.length > 1 && first.type === 'msg' && first.node.role === 'user' && first.node.kind === 'message'
  const spawnNote = t?.spawn && t.spawn !== 'seed'
  const head = (spawnNote || fold) && <div className="bubble-head">
    {spawnNote && <span className="spawned">{SPAWN_TITLE[t!.spawn!]}</span>}
    {fold && <button className="foldin" onClick={onFold}>{fold === 'folded' ? '⊕ expand earlier context' : '⊖ collapse earlier context'}</button>}
  </div>
  const render = (it: Item, copy?: React.ReactNode) => it.type === 'steps'
    ? <Steps key={it.nodes[0].id} nodes={it.nodes} open={it.nodes.some(n => n.id === focus)} live={live} />
    : <Message key={it.node.id} node={it.node} live={live} index={index} turn={t?.id} copy={copy} />
  const ref = b.nodes.find(n => n.meta?.ref)?.meta?.ref as Ref | undefined
  const lone = !split && items.length === 1 && first.type === 'msg' && first.node.role === 'user' && first.node.kind === 'message'
  const shellOnly = items.length === 1 && first.type === 'msg' && first.node.actor?.agent === 'shell'
  // a card's items, the copy button with the ✎ and ⋯ of its first message (on its own if it has none)
  const card = (its: Item[], button: React.ReactNode) => {
    const lead = its.findIndex(it => it.type === 'msg')
    return <>{its.map((it, k) => render(it, k === lead ? button : undefined))}{lead < 0 && button}</>
  }
  const rest = split ? items.slice(1) : items
  return (
    <div className={`bubble${current ? ' current' : ''}${t?.kind === 'compact' ? ' compact' : ''}${leaving ? ' leaving' : ''}${miss ? ' miss' : ''}`}
      data-turn={t?.id} data-hue={badge?.hue} data-key={b.key} data-index={index} title={miss ? t?.title : undefined} onClick={miss ? onReveal : undefined}>
      {ref && <RefLink r={ref} />}
      {split && <div className="bpart prompt">{head}{card([first], <CardCopy title="Copy the prompt" get={() => copyOf([first])} />)}</div>}
      <div className={`bpart${page ? ' page' : shellOnly ? ' bare' : lone ? ' prompt' : ''}`}>{!split && head}
        {tag && !lone && !shellOnly && !page && <div className="bubble-head by"><span className={`badge ${modelBadge(tag)!.hue}`}>{modelBadge(tag)!.label}</span></div>}
        {card(rest, <CardCopy title={pdfPage ? 'Copy the page: its text with the equations as LaTeX (read by MinerU on this machine)' : page ? 'Copy it' : lone ? 'Copy the prompt' : 'Copy the reply'}
          get={() => (pdfPage ? pageMarkdown(pdfPage.path, pdfPage.page, copyOf(items)) : copyOf(rest))} />)}</div>
      {onBranch && <button className="branch-here" title={doc ? 'insert editor' : 'branch here'} onClick={e => { e.stopPropagation(); onBranch() }}>{doc ? PLUS : MSG}</button>}
    </div>
  )
}


const fence = (lang: string, src: string) => { const f = '`'.repeat(Math.max(3, ...[...src.matchAll(/`{3,}/g)].map(m => m[0].length + 1))); return `${f}${lang}\n${src}\n${f}` }
const cell = (v: unknown) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/\|/g, '\\|').replace(/\n/g, ' ')
/** A pt-render call as markdown, so the renderers (and the `</>` toolbars) of fenced blocks draw it. */
function renderMd(tool: string, a: any): string | null {
  if (!a || typeof a !== 'object') return null
  const title = typeof a.title === 'string' && a.title ? `**${a.title}**\n\n` : ''
  switch (tool) {
    case 'show_chart': return a.vega_lite_spec ? title + fence('vega-lite', JSON.stringify(a.vega_lite_spec, null, 2)) : null
    case 'show_diagram': return typeof a.mermaid === 'string' ? title + fence('mermaid', a.mermaid) : null
    case 'show_math': return typeof a.latex === 'string' ? `$$\n${a.latex.trim()}\n$$` : null
    case 'show_table': {
      if (!Array.isArray(a.columns) || !Array.isArray(a.rows)) return null
      return title + [`| ${a.columns.map(cell).join(' | ')} |`, `|${a.columns.map(() => ' --- |').join('')}`,
        ...a.rows.map((r: unknown) => `| ${(Array.isArray(r) ? r : a.columns.map((c: string) => (r as any)?.[c])).map(cell).join(' | ')} |`)].join('\n')
    }
    case 'run_and_show': return typeof a.code === 'string' ? fence(a.runtime === 'sh' ? 'sh' : String(a.runtime ?? 'python'), a.code) : null
  }
  return null
}

/** The top of a fork: a wire up to the turn it branched from, which opens that context (◫: beside). */
function ForkFrom({ parent, titleOf, onOpen, onSplit }: { parent?: Turn; titleOf?: (g: string) => string | undefined; onOpen: (t: Turn) => void; onSplit?: (t: Turn) => void }) {
  if (!parent) return null
  const where = titleOf?.(parent.group)
  return (
    <div className="fork-from">
      <button className="ff-link" title="Open the context this branched from" onClick={e => { e.stopPropagation(); onOpen(parent) }}>
        <span className="glyph">↰</span>{where && <span className="ff-where">{where}</span>}<span className="ff-title">{parent.title || '(empty)'}</span>
      </button>
      {onSplit && <button className="ff-split" title="Open it beside: in the other half of the screen" onClick={e => { e.stopPropagation(); onSplit(parent) }}>◫</button>}
      <div className="ff-wire" />
    </div>
  )
}

/** Runs of tool calls, tool results, thinking-only and meta nodes fold into one "steps" item,
 *  except nodes with rich output (images, widgets), which show. */

const PEN = <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M10.5 2.5l3 3-8 8H2.5v-3z" /></svg>

/** ✎ on a prompt or a reply. A prompt can only be retyped where something came before it. */
function EditMsg({ node, index }: { node: PathNode; index: number }) {
  const prompt = useContext(PromptEditor), open = useContext(EditOpener)
  const texts = node.content.map((b, i) => ({ b, i })).filter(x => x.b.t === 'text') as { b: { t: 'text'; md: string }; i: number }[]
  if (!node.tree) return null
  if (node.content.some(b => b.t === 'page')) return null   // a PDF's page can't be rewritten (notes and branches on it can)
  if (mine(node) && open) {                         // a note or a command: rewritten in place
    const code = node.content.findIndex(b => b.t === 'code')
    const at = node.actor?.agent === 'shell' && code >= 0 ? code : texts[0]?.i
    if (at === undefined) return null
    const b = node.content[at]
    return <button className="msg-edit" title={b.t === 'code' ? 'Edit this command: it runs again' : 'Edit this note'} onClick={e => {
      e.stopPropagation()
      open(b.t === 'code' ? { tree: node.tree!, node: node.id, block: at, kind: 'code', lang: 'sh', source: b.src, rewrite: true }
        : { tree: node.tree!, node: node.id, block: at, kind: 'message', source: (b as { md: string }).md, rewrite: true })
    }}>{PEN}</button>
  }
  if (!texts.length) return null
  if (node.role === 'user') {
    if (!prompt || index < 1) return null
    const text = texts.map(x => stripReminders(splitSeed(x.b.md).prompt)).filter(Boolean).join('\n\n')
    return <button className="msg-edit" title="Edit this prompt: it opens where it was sent, and sending it makes a new branch" onClick={e => { e.stopPropagation(); prompt(index, text) }}>{PEN}</button>
  }
  if (node.role !== 'assistant' || !open) return null
  const big = texts.reduce((a, x) => (x.b.md.length > a.b.md.length ? x : a))
  return <button className="msg-edit" title="Edit this reply: saving makes a new branch with your version" onClick={e => {
    e.stopPropagation(); open({ tree: node.tree!, node: node.id, block: big.i, kind: 'message', source: big.b.md })
  }}>{PEN}</button>
}

const DOTS = <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" /></svg>

/** ⋯ on a node: a new note from it, copy it (linked, to paste under another turn; or its content), delete it. */
function NodeMenu({ node, turn }: { node: PathNode; turn?: string }) {
  const ops = useContext(Ops)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    addEventListener('pointerdown', close, true)
    return () => removeEventListener('pointerdown', close, true)
  }, [open])
  if (!ops || !node.tree) return null
  const act = (f: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); setOpen(false); f() }
  return (
    <span ref={box} className={`node-menu${open ? ' open' : ''}`} onClick={e => e.stopPropagation()}>
      <button className="msg-more" title="More" onClick={() => setOpen(o => !o)}>{DOTS}</button>
      {open && <div className="menu">
        <button onClick={act(() => ops.newFrom(node))} title="A new note holding a copy of this">New from this node</button>
        <button onClick={act(() => ops.copyRef(node, turn))} title="Paste (⌘V) under the turn on screen in any chat: it shows this node, linked to where it came from">Copy (hyperlinked)</button>
        <button onClick={act(() => ops.copyContent(node))} title="Just its text">Copy (content only)</button>
        {mine(node) && <button className="danger" onClick={act(() => ops.del(node))}>Delete</button>}
      </div>}
    </span>
  )
}

function Message({ node, live, index, turn, copy }: { node: PathNode; live: boolean; index: number; turn?: string
  /** the card's copy button: the first message of a card carries it, beside its ✎ and ⋯ (shown on the card's hover) */
  copy?: React.ReactNode }) {
  const ops = useContext(Ops)
  if (ops?.deleting.has(node.id)) {
    return <div className="msg deleted" data-node={node.id}>Deleted. <button onClick={e => { e.stopPropagation(); ops.undo(node.id) }} title="Undo (⌘Z)">Undo?</button></div>
  }
  const ref = node.meta?.ref as Ref | undefined
  const tools = <span className={`msg-tools${copy ? ' lead' : ''}`}><EditMsg node={node} index={index} /><NodeMenu node={node} turn={turn} />{copy}</span>
  if (node.kind === 'note') return <div className="divider" data-node={node.id}><span>context compacted · {when(node.ts)}</span></div>
  if (node.meta?.compact_summary) {
    return <details className="summary" data-node={node.id}><summary>summary of the earlier conversation</summary><Blocks blocks={node.content} node={node} live={live} /></details>
  }
  const page = node.content.find(b => b.t === 'page')
  if (page) return <div className={`msg page${ref ? ' ref' : ''}`} data-node={node.id}><PdfPage path={page.path} page={page.page} />{tools}</div>
  const code = node.source?.adapter === 'script' ? node.content.find(b => b.t === 'code') as { src: string; lang?: string } | undefined : undefined
  if (code) return <div className="msg page script" data-node={node.id}>
    <ScriptEditor src={code.src} lang={code.lang} onSave={to => rewriteNode({ tree: node.tree, node: node.id, to })} />{copy && <span className="msg-tools lead">{copy}</span>}</div>
  return <div className={`msg ${node.role}${node.actor?.agent === 'shell' ? ' shell' : node.actor?.agent === 'editor' ? ' note' : ''}${ref ? ' ref' : ''}`} data-node={node.id}><Blocks blocks={node.content} node={node} live={live} />{tools}</div>
}

function Steps({ nodes, open, live }: { nodes: PathNode[]; open: boolean; live: boolean }) {
  const names: string[] = []
  let images = 0, notes = 0
  for (const n of nodes) for (const b of n.content) {
    if (b.t === 'tool_use') names.push(b.name)
    else if (b.t === 'image' || (b.t === 'tool_result' && b.content.some(c => c.t === 'image'))) images++
    else if (b.t === 'text' && n.role === 'assistant') notes++
  }
  const counts = [...names.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())]
  const label = [names.length ? counts.map(([k, v]) => (v > 1 ? `${k} ×${v}` : k)).join(', ') : notes || images ? '' : 'thinking',
    images ? `${images} image${images > 1 ? 's' : ''}` : '', notes ? `${notes} note${notes > 1 ? 's' : ''} along the way` : ''].filter(Boolean).join(' · ')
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

function BlockView(p: { b: Block; i: number; node: PathNode; live: boolean }) {
  const open = useContext(EditOpener), ed = useContext(Editing)
  const { node, i } = p
  // in a note or a command, an element edited (an equation, a table) rewrites it in place
  const ctx = useMemo(() => (open && node.tree ? { at: { tree: node.tree, node: node.id, block: i }, open: mine(node) ? (e: EditOpen) => open({ ...e, rewrite: true }) : open } : null), [open, node.tree, node.id, i])  // eslint-disable-line react-hooks/exhaustive-deps
  if (ed && ed.e.tree === node.tree && ed.e.node === node.id && ed.e.block === i) return <InlineEdit e={ed.e} block={p.b} onDone={ed.done} />
  const run = useContext(RunCtx)
  return <EditCtx.Provider value={ctx}><RunCtx.Provider value={node.role === 'assistant' ? run : null}><BlockBody {...p} /></RunCtx.Provider></EditCtx.Provider>
}

function BlockBody({ b, i, node, live }: { b: Block; i: number; node: PathNode; live: boolean }) {
  switch (b.t) {
    case 'text': {
      const { seed, prompt } = splitSeed(b.md)
      if (!seed) return live && node.meta?.format !== 'plain' ? <Md text={prompt} agent={node.role === 'assistant'} /> : <div className="plain"><Tagged text={stripReminders(prompt)} render={(t, k) => <span key={k}>{t}</span>} /></div>
      // the context it was given is not shown (the wire above leads back to it): only what it was
      const d = seedInfo(seed).doc, quote = d ? stickyQuote(b.md) : ''
      const own = quote ? prompt.replace(/^(?:>[^\n]*\n)+\n?/, '').trim() : prompt
      const abbr = quote.replace(/\s+/g, ' ').trim()
      // what was above is drawn above: only a quoted selection gets a line of its own
      return <>
        {quote && <div className="seed-chip"><b>Selection{d?.title ? ` in ${d.title}` : ''}:</b> <span title={quote.slice(0, 1200)}>“{abbr.length > 140 ? `${abbr.slice(0, 140)}…` : abbr}”</span></div>}
        {live ? <Md text={own} /> : <div className="plain"><Tagged text={stripReminders(own)} render={(t, k) => <span key={k}>{t}</span>} /></div>}
      </>
    }
    case 'image': return <Src kind="image" source="" formats={[imageFormat(blobUrl(b.blob, b.mime))]}><VisualView v={{ k: 'image', node: node.id, blob: b.blob, mime: b.mime }} tree="" /></Src>
    case 'code': {
      const out = (b.outputs ?? []).filter(o => o.t === 'text').map(o => (o as { md: string }).md).join('\n')
      if (node.actor?.agent === 'shell') {           // a command run from the shell field: a terminal's look
        const exit = node.meta?.exit as number | null | undefined
        // the command is a field: edited and ↵, it runs again (in the folder it ran in) and is saved
        return <Src kind="code" lang="shell" source={b.src}><div className="shell-run">
          <ShellLine src={b.src} prompt={node.meta?.prompt as string | undefined} onRun={to => rewriteNode({ tree: node.tree, node: node.id, to })} />
          {out ? <pre className="sh-out"><Ansi text={out.replace(/\n$/, '')} /></pre> : null}
          {exit ? <pre className="sh-exit">{`[exit ${exit}]`}</pre> : null}</div></Src>
      }
      return <>
        <Src kind="code" lang={b.lang} source={b.src}><pre className="code"><code>{b.src}</code></pre></Src>
        {out && <pre className="code-out">{out}</pre>}
        {b.outputs?.some(o => o.t !== 'text') && <Blocks blocks={b.outputs.filter(o => o.t !== 'text')} node={node} live={live} />}
      </>
    }
    case 'thinking': return b.text ? <details className="think"><summary>thinking</summary><div className="pre">{b.text}</div></details> : <div className="think">thinking (redacted)</div>
    case 'tool_use': {
      const input = b.input as Record<string, unknown> | null
      const pg = pageOf(b.name, input)
      if (pg && (pg.html || pg.file)) {                // a widget, or an artifact it published: its page, sized to fit or as a link
        return <Src kind="widget" lang="html" source={pg.html ?? pg.file ?? ''}>{live
          ? <PageFrame tree={node.tree!} node={node.id} i={i} title={pg.title} artifact={pg.kind === 'artifact'} />
          : <div className="vbox"><VisualView v={{ k: 'widget', node: node.id, i, title: pg.title }} tree={node.tree} live={false} /></div>}</Src>
      }
      const tool = renderTool(b.name), md = tool ? renderMd(tool, input) : null
      if (md) return <Md text={md} agent />
      const s = typeof b.input === 'string' ? b.input : JSON.stringify(b.input, null, 2)
      return <details className="tool"><summary>→ <b>{b.name}</b> {oneLine(s, 110)}</summary><pre>{s}</pre></details>
    }
    case 'tool_result': {
      const text = b.content.map(c => (c.t === 'text' ? c.md : '')).join('\n')
      const imgs = b.content.filter(c => c.t === 'image')
      if (runCalls.has(b.for)) return <pre className={`code-out${b.is_error ? ' error' : ''}`}>{text}</pre>
      return (
        <>
          <details className={`tool result${b.is_error ? ' error' : ''}`}>
            <summary>← {b.is_error ? 'error: ' : ''}{oneLine(text, 110) || (imgs.length ? `${imgs.length} image(s)` : '(empty)')}</summary>
            <pre>{text}</pre>
          </details>
          {imgs.map((c, k) => <BlockBody key={k} b={c} i={k} node={node} live={live} />)}
        </>
      )
    }
    case 'file': return <a className="file" href={`/api/blob/${b.blob}`} download={b.name}>📎 {b.name}</a>
  }
  return null
}

const tildeOf = (p: string, home: string) => (home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p)

/** A shell command, editable where it is: ↵ runs it again (and saves it); Esc puts it back. */
function ShellLine({ src, prompt, onRun }: { src: string; prompt?: string; onRun: (to: string) => Promise<unknown> }) {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'idle' | 'running' | 'error'>('idle')
  const run = useRef(onRun); run.current = onRun
  useEffect(() => {
    let cur = src
    const v = createEditor(host.current!, {
      doc: src, plain: true, terminal: true,
      onChange: t => { cur = t },
      onSubmit: () => {
        if (!cur.trim()) return
        setState('running')
        run.current(cur).then(() => setState('idle'), () => setState('error'))
      },
      keys: [{ key: 'Escape', run: x => { x.dispatch({ changes: { from: 0, to: x.state.doc.length, insert: src } }); x.contentDOM.blur(); return true } }],
    })
    return () => v.destroy()
  }, [src])
  return <div className={`sh-line ${state}`} onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
    <ShellPrompt text={prompt} /><div ref={host} className="sh-cmd" />{state === 'running' && <span className="sh-running">running…</span>}{state === 'error' && <span className="sh-running">failed</span>}
  </div>
}
