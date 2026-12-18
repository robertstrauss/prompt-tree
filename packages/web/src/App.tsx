import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, LANE_W, type CanvasApi, type GraphLink, type OpenOpts } from './Canvas.tsx'
import { ChatView } from './ChatView.tsx'
import { DiffView, GitSidebar } from './GitSidebar.tsx'
import { mainLine } from '../../core/src/mainline.ts'
import { onStoreChange, getDirs, getGraph, getLog, getRepos, getShow, search as searchApi, getAgents, type Agent, type SearchHit, type Semantic, type Commit, type Graph, type Repo, type Turn, listDocs, importDoc, getWorkspace, saveWorkspace, syncNotes, getLinks, type ListState } from './api.ts'
import { EmptyHint, KindFilter, ModeSwitch, type Kind, type Mode } from './Workspace.tsx'
import { pageTexts } from './pdf.tsx'
import { CARD, prepare, type Item, type Search } from './prepare.ts'
import { KINDS, LABELS, useSettings } from './settings.ts'
import { setDark } from './dark.ts'
import { BugButton } from './BugButton.tsx'
import { useDrafts } from './drafts.ts'
import { oneLine } from '../../core/src/turns.ts'
import { commonDir, dirTree, within } from './dirtree.ts'
import { RootPicker, tilde } from './RootPicker.tsx'
import { ListSidebar } from './ListSidebar.tsx'
import { ItemActions } from './ItemMenu.tsx'
import { forksIn } from './forks.ts'
import { Connections } from './Connections.tsx'
import { newKey, parseNewKey } from './newkey.ts'
import { PageViewer } from './PageFrame.tsx'
import { KeysDialog } from './KeysDialog.tsx'
import { Palette, type Command } from './Palette.tsx'
import { graphLayout, type Pos } from './graphlayout.ts'
import { GraphSim } from './physics.ts'
import * as keys from './keys.ts'

// the root folder ('' = every chat, coding or not); unset: the folder holding every session's
const ROOT_KEY = 'pt.root'
const savedRoot = () => localStorage.getItem(ROOT_KEY)

/** An eight-toothed gear, outline. */
const GEAR = (() => {
  const pts: string[] = []
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2
    for (const [da, r] of [[-0.2, 7.2], [-0.13, 9.6], [0.13, 9.6], [0.2, 7.2]] as const) {
      pts.push(`${(12 + r * Math.cos(a + da)).toFixed(2)},${(12 + r * Math.sin(a + da)).toFixed(2)}`)
    }
  }
  return `M${pts.join('L')}Z`
})()

const SUN = <svg className="sun" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="8" cy="8" r="2.8" /><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" /></svg>
const MOON = <svg className="moon" viewBox="0 0 16 16" width="12" height="12" fill="currentColor"><path d="M13.2 10.4A5.6 5.6 0 0 1 5.6 2.8a5.6 5.6 0 1 0 7.6 7.6z" /></svg>

function Switch({ label, hint, on, set }: { label: string; hint?: string; on: boolean; set: (v: boolean) => void }) {
  return (
    <label className="switch">
      <span><span className="slabel">{label}</span>{hint && <span className="shint">{hint}</span>}</span>
      <input type="checkbox" checked={on} onChange={e => set(e.target.checked)} />
      <span className="track"><span className="knob" /></span>
    </label>
  )
}

/** The search count's tooltip: what kind of matching ran. */
function semanticNote(s: Semantic | undefined): string {
  if (!s) return 'Exact matches only: no local embedding model found (e.g. `ollama pull nomic-embed-text`, or set PT_EMBED_MODEL)'
  if (s.error) return `Exact matches only: ${s.model} failed (${s.error})`
  return `Exact and semantic matches (${s.model}${s.done < s.total ? `, ${s.done} of ${s.total} turns embedded so far` : ''}); ≈ marks turns found by meaning only`
}

/** The settings' "new prompts": the shell, the editor, or an agent's model. */
function DefaultNew({ value, set }: { value: string; set: (v: string) => void }) {
  const [list, setList] = useState<Agent[]>([])
  useEffect(() => { getAgents().then(setList, () => {}) }, [])
  return (
    <select className="defnew" value={value} onChange={e => set(e.target.value)} title="What a new chat's prompt field sends to; in a chat, fields keep the chat's own">
      <option value="shell">Shell</option>
      <option value="editor">Editor (note)</option>
      {list.filter(a => a.available).map(a => <optgroup key={a.id} label={a.name}>{a.models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</optgroup>)}
      {!list.some(a => a.models.some(m => m.id === value)) && !['shell', 'editor'].includes(value) && <option value={value}>{value}</option>}
    </select>
  )
}

interface Open extends OpenOpts { turn: Turn; key: number; sent?: boolean; /** bumped when its conversation changed in the store */ rev?: number; fresh?: { key: string; dir: string; doc: boolean; home: string } }

export function App() {
  const [g, setG] = useState<Graph | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [open, setOpen] = useState<Open | null>(null)
  // split: a second chat in the other half (over the canvas), beside the one open in half mode
  const [side, setSide] = useState<Open | null>(null)
  const [entered, setEntered] = useState(false)
  const [settings, set] = useSettings()
  const flag = (key: (typeof LABELS)[number]['key']) => {
    const l = LABELS.find(x => x.key === key)!
    return <Switch key={key} label={l.label} hint={l.hint} on={settings[key]} set={v => set(key, v)} />
  }
  useEffect(() => setDark(settings.dark), [settings.dark])
  const [showSettings, setShowSettings] = useState(false)
  const [connOpen, setConnOpen] = useState(false)
  const settingsPane = useRef<HTMLDivElement>(null)
  const settingsButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {                                  // a click anywhere else closes the settings
    if (!showSettings) return
    const down = (e: PointerEvent) => {
      const t = e.target as Node
      if (!settingsPane.current?.contains(t) && !settingsButton.current?.contains(t)) setShowSettings(false)
    }
    addEventListener('pointerdown', down, true)
    return () => removeEventListener('pointerdown', down, true)
  }, [showSettings])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<{ q: string; list: SearchHit[]; semantic?: Semantic } | null>(null)
  const [hitAt, setHitAt] = useState(-1)
  const [results, setResults] = useState<{ open: boolean; sel: number }>({ open: false, sel: -1 })   // the ranked list under the search box
  const [findStep, setFindStep] = useState(0)        // Enter in the search box while a chat is open full screen
  const [zen, setZen] = useState(false)               // full screen only: chrome slides away, no wires
  const [chatTime, setChatTime] = useState<CanvasApi | null>(null)   // a chat's times, for the git sidebar in timeline mode
  const chatTimeRef = useMemo(() => ({ current: chatTime }), [chatTime])
  const [peek, setPeek] = useState(false)             // zen: the mouse is at the top, the chrome is back
  const zenOn = zen && !!open                         // zen is for reading: any chat or document open, full or split
  useEffect(() => {
    if (!zenOn) { setPeek(false); return }
    const m = (e: MouseEvent) => setPeek(p => (e.clientY < (p ? 64 : 28)))
    addEventListener('mousemove', m)
    return () => removeEventListener('mousemove', m)
  }, [zenOn])
  // split: where the line between the halves is (a fraction of the width), dragged; double-click: the middle
  const panes = useRef<HTMLDivElement>(null)
  const [splitAt, setSplitAt] = useState(() => Math.min(0.8, Math.max(0.2, +(localStorage.getItem('pt.splitAt') ?? '') || 0.5)))
  useEffect(() => { localStorage.setItem('pt.splitAt', String(splitAt)) }, [splitAt])
  const dragSplit = (e: React.PointerEvent) => {
    e.preventDefault()
    const r = panes.current!.getBoundingClientRect()
    const move = (ev: PointerEvent) => setSplitAt(Math.min(0.8, Math.max(0.2, (ev.clientX - r.left) / r.width)))
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); document.body.classList.remove('resizing') }
    addEventListener('pointermove', move); addEventListener('pointerup', up)
    document.body.classList.add('resizing')
  }
  // the open chat's title bar sits in the top bar, between the search and the buttons
  const [barSlot, setBarSlot] = useState<HTMLDivElement | null>(null)
  const canvas = useRef<CanvasApi | null>(null)
  const toggleListRef = useRef(() => {})
  // the folder is centred in the whole bar, as wide as the room left between what is on either side
  const sideRoom = useCallback((bar: HTMLDivElement | null) => {
    if (!bar) return
    const fit = () => {
      const l = bar.querySelector<HTMLElement>('.hud')?.getBoundingClientRect().right ?? 0
      const r = bar.querySelector<HTMLElement>('.corner')?.getBoundingClientRect().left ?? innerWidth
      const b = bar.getBoundingClientRect(), mid = b.left + b.width / 2, room = Math.max(120, r - l - 24)
      bar.style.setProperty('--mid-room', `${room}px`)
      // centred if it fits there, else as near the centre as the neighbours let it be
      const w = Math.min(room, bar.querySelector<HTMLElement>('.tb-mid .rootpick')?.getBoundingClientRect().width ?? 0)
      const x = Math.min(Math.max(mid, l + 12 + w / 2), r - 12 - w / 2)
      bar.style.setProperty('--mid-x', `${Math.round(x - b.left)}px`)
    }
    const ro = new ResizeObserver(fit)
    ro.observe(bar); for (const c of bar.querySelectorAll(':scope > *, .tb-mid .rootpick, .mswitch, .searchbox')) ro.observe(c)
    document.addEventListener('transitionend', fit)     // (the search box and the file list slide: the neighbours move)
    const mo = new MutationObserver(() => { for (const c of bar.querySelectorAll('.tb-mid .rootpick, .mswitch')) ro.observe(c); fit() })
    mo.observe(bar, { childList: true, subtree: true })
    fit()
  }, [])
  // a new chat: the chat view as for any chat, with no turns yet, only the prompt (a draft meanwhile,
  // whose card under its folder opens it again)
  const openFresh = (key: string) => {
    const k = parseNewKey(key)
    if (!k) return
    const id = `draft:${key}`, ts = new Date().toISOString()
    const turn = { id, tree: id, group: id, parent: null, ts, last_ts: ts, first: id, last: id, nodes: 0, title: k.doc ? 'New note' : 'New chat',
      preview: '', role: 'user', models: [], images: [], visuals: [], tools: 0, kind: 'prompt' } as unknown as Turn
    setOpen({ mode: 'full', turn, key: ++openKey.current, fresh: { key, dir: k.dir, doc: k.doc, home }, from: canvas.current?.rectOf(id) ?? undefined })
    setEntered(true)
  }
  const openFreshRef = useRef(openFresh); openFreshRef.current = openFresh
  const workRef = useRef(false), addRef = useRef<(g: string) => void>(() => {})
  const newIn_ = (dir: string) => openFresh(newKey(dir, docs))
  const newRef = useRef(() => {}); newRef.current = () => newIn_(root || home)
  const [keysOpen, setKeysOpen] = useState(false)
  const [pal, setPal] = useState<null | 'all' | 'items'>(null)
  useEffect(() => {                                  // ⌘K: the command palette; ⌘P: quick open
    const k = (e: KeyboardEvent) => {
      const which = keys.is(e, 'palette') ? 'all' : keys.is(e, 'quick') ? 'items' : null
      if (!which || !document.querySelector('.app:not(.starting)')) return
      e.preventDefault(); e.stopPropagation()
      setPal(p => (p === which ? null : which))
    }
    addEventListener('keydown', k, true)
    return () => removeEventListener('keydown', k, true)
  }, [])
  useEffect(() => {                                  // anywhere (the canvas, a chat, a document): the file list (f), a new prompt (n)
    const k = (e: KeyboardEvent) => {                // (not while typing: keys.is; not when something else took the key)
      if (e.defaultPrevented || document.querySelector('.keys-back, .pal-back, .pageview-back') || !document.querySelector('.app:not(.starting)')) return
      if (keys.is(e, 'list')) { e.preventDefault(); toggleListRef.current() }
      else if (keys.is(e, 'new')) { e.preventDefault(); newRef.current() }
    }
    addEventListener('keydown', k)
    return () => removeEventListener('keydown', k)
  }, [])
  useEffect(() => {                                  // ⌘F / Ctrl-F: our search, not the browser's find bar
    const k = (e: KeyboardEvent) => {
      if (!keys.is(e, 'search')) return
      const i = document.querySelector<HTMLInputElement>('.searchbox input')
      if (!i) return
      e.preventDefault(); setPeek(true); i.focus(); i.select()
    }
    addEventListener('keydown', k, true)
    return () => removeEventListener('keydown', k, true)
  }, [])
  // git sidebar: repositories, the one shown (followed or pinned), its commits, an open diff
  const [repos, setRepos] = useState<Repo[]>([])
  const [repo, setRepo] = useState<{ root: string | null; pinned: boolean }>({ root: null, pinned: false })
  const [commits, setCommits] = useState<Commit[] | null>(null)
  const [gitErr, setGitErr] = useState<string | null>(null)
  const [diff, setDiff] = useState<{ sha: string; text: string | null } | null>(null)
  const openKey = useRef(0)
  const [rootSet, setRootSet] = useState<string | null>(savedRoot)
  const [home, setHome] = useState('')
  useEffect(() => { getDirs().then(d => setHome(d.home), () => {}) }, [])
  const cwdOf = useMemo(() => new Map((g?.trees ?? []).flatMap(t => (t.cwd ? [[t.id, t.cwd] as const] : []))), [g])
  const root = rootSet ?? (home || commonDir([...cwdOf.values()]))   // default: the home folder (temp folders' sessions aside)
  const pickRoot = useCallback((r: string) => { localStorage.setItem(ROOT_KEY, r); setRootSet(r) }, [])
  const inRoot = useCallback((group: string) => !root || within(cwdOf.get(group), root), [root, cwdOf])
  // Work (a blank canvas; what is opened from the file list) or Explore (everything in the workspace,
  // the kinds chosen in the search box's filter). The startup screen asks for both.
  const [wmode, setWmodeState] = useState<Mode>(() => (localStorage.getItem('pt.mode') === 'explore' ? 'explore' : 'work'))
  const setWmode = (m: Mode) => { localStorage.setItem('pt.mode', m); setWmodeState(m) }
  const work = wmode === 'work'
  // past the start screen: kept, so a reload comes back to the same workspace and mode
  const [started, setStartedState] = useState(() => localStorage.getItem('pt.started') === '1' && !!localStorage.getItem(ROOT_KEY))
  const setStarted = (v: boolean) => { localStorage.setItem('pt.started', v ? '1' : '0'); setStartedState(v) }
  const [kinds, setKindsState] = useState<Set<Kind>>(() => {
    try { const k = JSON.parse(localStorage.getItem('pt.kinds') ?? 'null'); if (Array.isArray(k)) return new Set(k) } catch { /* */ }
    return new Set<Kind>(localStorage.getItem('prompt-tree.view') === 'documents' ? ['pdf', 'md'] : ['chats'])
  })
  const setKinds = (k: Set<Kind>) => { localStorage.setItem('pt.kinds', JSON.stringify([...k])); setKindsState(k) }
  const kindOf = useMemo(() => new Map((g?.trees ?? []).map(t => [t.id, (t.doc ? t.docKind ?? 'pdf' : 'chats') as Kind])), [g])
  const isDoc = useMemo(() => new Set((g?.trees ?? []).filter(t => t.doc).map(t => t.id)), [g])
  // the canvas as columns (each chat or document a column of its turns or pages) or as a graph (one
  // card each, anywhere, wired by what links them)
  const [gmode, setGmode] = useState(() => localStorage.getItem('pt.graph') === '1')
  useEffect(() => { localStorage.setItem('pt.graph', gmode ? '1' : '0') }, [gmode])
  const [fileLinks, setFileLinks] = useState<{ from: string; to: string; kind: 'read' | 'wrote' }[]>([])
  useEffect(() => { if (gmode && g) getLinks().then(setFileLinks, () => {}) }, [gmode, g])
  // Work: what is open on the canvas, left to right, and the file list; kept in the workspace's .prompt-tree/
  const [openList, setOpenList] = useState<string[]>([])
  const [wsLoaded, setWsLoaded] = useState<string | null>(null)   // the root whose .prompt-tree was read
  // "documents" (the old view): the canvas shows documents and no chats (a page is the unit; new is a note)
  const docs = work ? false : !kinds.has('chats') && (kinds.has('pdf') || kinds.has('md') || kinds.has('code'))
  const view = work ? 'work' : [...kinds].sort().join('+')
  // Explore with PDFs shown: those not read yet are read (their pages' text) and stored, newest first.
  // (Work reads a PDF when it is opened.)
  const readAll = started && !work && (kinds.has('pdf') || kinds.has('md') || kinds.has('code'))
  const [reading, setReading] = useState<{ done: number; total: number; name?: string } | null>(null)
  useEffect(() => {
    if (!readAll || !root) return
    let live = true
    ;(async () => {
      const { docs: found, changed } = await listDocs(root).catch(() => ({ docs: [], changed: 0 }))
      if (changed && live) await getGraph().then(setG, () => {})
      const todo = found.filter(d => !d.pages && /\.pdf$/i.test(d.path)).slice(0, 80)
      for (let i = 0; i < todo.length && live; i++) {
        setReading({ done: i, total: todo.length, name: todo[i].name })
        try { const { title, pages, ars } = await pageTexts(todo[i].path); if (pages.length) await importDoc(todo[i].path, pages, title, ars) }
        catch { /* unreadable (encrypted, damaged): skipped */ }
        if (live && (i % 4 === 3 || i === todo.length - 1)) await getGraph().then(setG, () => {})
      }
      if (live) setReading(null)
    })()
    return () => { live = false; setReading(null) }
  }, [readAll, root])

  useEffect(() => { getGraph().then(setG, e => setErr((e as Error).message ?? String(e))) }, [])
  // documents: which cite which (found on the server from their reference lists)
  const [cites, setCites] = useState<{ from: string; to?: string; title: string }[]>([])
  useEffect(() => {
    if (!(kinds.has('pdf') || work) || !settings.citations || !g) { setCites([]); return }
    let live = true
    const t = setTimeout(() => fetch('/api/citations').then(r => r.json()).then(j => live && setCites(j.cites ?? []), () => {}), 400)
    return () => { live = false; clearTimeout(t) }
  }, [kinds, work, settings.citations, g])
  useEffect(() => {
    if (!settings.gitSidebar || repos.length) return
    getRepos().then(rs => { setRepos(rs); setRepo(r => (r.root ? r : { root: rs[0]?.root ?? null, pinned: false })) }, e => setGitErr((e as Error).message))
  }, [settings.gitSidebar, repos.length])
  useEffect(() => {
    if (!settings.gitSidebar || !repo.root) return
    let live = true
    setCommits(null); setGitErr(null)
    getLog(repo.root).then(c => live && setCommits(c), e => live && setGitErr((e as Error).message))
    return () => { live = false }
  }, [settings.gitSidebar, repo.root])
  const openDiff = useCallback((sha: string) => {
    if (!repo.root) return
    setDiff({ sha, text: null })
    getShow(repo.root, sha).then(text => setDiff(d => (d?.sha === sha ? { sha, text } : d)), e => setDiff({ sha, text: String((e as Error).message) }))
  }, [repo.root])
  const onRepo = useCallback((root: string | null, pinned: boolean) => setRepo({ root, pinned }), [])
  const gitOn = settings.gitSidebar
  const commitsByTurn = useMemo(() => {
    const m = new Map<string, string[]>()
    if (gitOn) for (const c of commits ?? []) if (c.turn) (m.get(c.turn) ?? m.set(c.turn, []).get(c.turn)!).push(c.sha)
    return m
  }, [commits, gitOn])
  const gitStamps = useMemo(() => (gitOn && settings.timeline ? (commits ?? []).map(c => c.ts) : undefined), [commits, gitOn, settings.timeline])

  // search as you type (debounced); Esc clears
  useEffect(() => {
    const s = q.trim()
    if (!s) { setHits(null); return }
    // in an open chat or document: the words as typed, together (not each anywhere on a page; not by meaning)
    const within = open?.mode === 'full'
    const t = setTimeout(() => searchApi(s, within).then(r => { setHits({ q: s, list: r.turns, semantic: r.semantic }); setHitAt(-1) }, () => setHits({ q: s, list: [] })), 220)
    return () => clearTimeout(t)
  }, [q, open?.mode === 'full'])                      // eslint-disable-line react-hooks/exhaustive-deps
  const search: Search | null = useMemo(() => (hits ? { hits: new Map(hits.list.map(h => [h.id, h.snip])) } : null), [hits])

  const allDrafts = useDrafts()
  const openSet = useMemo(() => new Set(openList), [openList])
  // the list as it can be shown: a chat deleted since, or a new chat's draft thrown away, is left out
  // (the kept list still has it, should it come back)
  const columns = useMemo(() => {
    const known = new Set(g?.trees.map(t => t.id))
    return openList.filter(gr => known.has(gr) || (gr.startsWith('draft:') && gr.slice(6) in allDrafts))
  }, [openList, g, allDrafts])
  // a session that has since joined another chat as its fork: that chat
  useEffect(() => {
    if (!g) return
    const into = new Map(g.trees.flatMap(t => t.merged.map(m => [m, t.id] as const)))
    setOpenList(l => (l.some(x => into.has(x)) ? [...new Set(l.map(x => into.get(x) ?? x))] : l))
  }, [g, openList])
  // (cards of documents' pages show the page itself. Cutting out its figures, tables and equations
  // instead — prepare(…, layoutOf) with Canvas onNear → pagework.want — is kept but off: it was slow on
  // screen and looked worse than the page.)
  const items = useMemo(() => {
    const shown = (group: string) => work ? openSet.has(group) : kinds.has(kindOf.get(group) ?? 'chats') && (!root || inRoot(group))
    const base = g && started ? prepare(g.turns.filter(t => shown(t.group)), g.trees, settings, expanded, search) : []
    // drafts: a ghost card under the turn each was begun after
    const byId = new Map(base.map(t => [t.id, t]))
    // (commands put above a chat's prompt by a Run button come before its draft, in line: `<end>#…` keys)
    const ds = Object.values(allDrafts).sort((x, y) => (x.key < y.key ? -1 : 1))
    const before = (d: (typeof ds)[number]) => ds.filter(x => x.parent === d.parent && x.key.startsWith(`${d.parent}#`) && (d.key === d.parent || x.key < d.key)).at(-1)
    const ghosts = ds.flatMap(d => {
      const p = byId.get(d.parent)
      if (!p || (p.state !== 'normal' && p.state !== 'hit')) return []
      const up = before(d)
      return [{ ...p, id: `draft:${d.key}`, parent: up ? `draft:${up.key}` : p.id, kind: 'draft' as Item['kind'], ts: d.updated, last_ts: d.updated, main: undefined, title: oneLine(d.text, 140) || '(draft)',
                preview: '', models: [d.model], visuals: [], vis: [], images: [], tools: 0, spawn: undefined, fold: undefined, h: CARD.line, gap: undefined, state: 'normal' as const }]
    })
    // a new chat not sent yet: a card of its own, under its folder
    const fresh = !started ? [] : Object.values(allDrafts).flatMap(d => {
      const k = parseNewKey(d.key)
      if (!k || (root && !(k.dir === root || k.dir.startsWith(root.replace(/\/$/, '') + '/')))) return []
      const id = `draft:${d.key}`
      return [{ id, tree: id, group: id, parent: null, ts: d.updated, last_ts: d.updated, first: id, last: id, nodes: 0, role: 'user',
        title: oneLine(d.text, 140) || '(draft)', preview: '', models: [d.model], images: [], visuals: [], vis: [], tools: 0,
        kind: 'draft' as Item['kind'], h: CARD.line, state: 'normal' as const } as Item]
    })
    return ghosts.length || fresh.length ? [...base, ...ghosts, ...fresh] : base
  }, [g, settings, expanded, search, allDrafts, root, inRoot, work, openSet, kinds, kindOf, started])
  const [gposTick, setGposTick] = useState(0)        // a card was moved in the graph
  const graphBase = useMemo(() => {
    if (!gmode || !g) return null
    // one card each: a document's first page, a chat's latest turn
    const rep = new Map<string, Item>()
    for (const t of items) {
      if (t.id.startsWith('draft:') && t.parent) continue
      const r = rep.get(t.group)
      const better = !r ? true : isDoc.has(t.group) ? (!t.parent && r.parent) || (!!t.parent === !!r.parent && t.ts < r.ts) : t.last_ts > r.last_ts && !t.sticky
      if (better) rep.set(t.group, t)
    }
    const nodes = [...rep.values()].map(t => ({ ...t, parent: null }))
    const groupOf = new Map(g.turns.map(t => [t.id, t.group]))
    const links: GraphLink[] = [], seen = new Set<string>()
    const link = (a: string | undefined, b: string | undefined, kind: GraphLink['kind']) => {
      const ra = a && rep.get(a), rb = b && rep.get(b)
      if (!ra || !rb || a === b || seen.has(`${a}>${b}>${kind}`)) return
      seen.add(`${a}>${b}>${kind}`); links.push({ from: ra.id, to: rb.id, kind })
    }
    for (const t of g.turns) if (t.parent) { const pg = groupOf.get(t.parent); if (pg && pg !== t.group) link(pg, t.group, t.sticky ? 'note' : t.spawn ? 'spawn' : 'branch') }
    for (const c of cites) if (c.to) link(groupOf.get(c.from), groupOf.get(c.to), 'cites')
    for (const l of fileLinks) l.kind === 'wrote' ? link(l.from, l.to, 'wrote') : link(l.from, l.to, 'read')
    // where each is: kept (per workspace, by chat or document) once placed
    const KEY = `pt.gpos:${root}`
    let known: Pos = new Map()
    try { known = new Map(Object.entries(JSON.parse(localStorage.getItem(KEY) ?? '{}'))) } catch { /* none */ }
    const gOf = new Map(nodes.map(n => [n.id, n.group]))
    const box = (t: Item) => ({ id: t.group, w: LANE_W, h: t.h + 84, cluster: cwdOf.get(t.group) ?? parseNewKey(t.group.slice(6))?.dir ?? '' })
    const boxes = nodes.map(box), glinks = links.map(l => ({ from: gOf.get(l.from) ?? l.from, to: gOf.get(l.to) ?? l.to }))
    const at = graphLayout(boxes, glinks, known)
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(at)))
    let ox = Infinity, oy = Infinity
    for (const p of at.values()) { ox = Math.min(ox, p.x); oy = Math.min(oy, p.y + 84) }
    return { items: nodes, links, boxes, glinks, at, origin: { x: ox, y: oy }, key: boxes.map(b => b.id).join() + '|' + glinks.map(l => l.from + '>' + l.to).join() }
  }, [gmode, g, items, isDoc, cites, fileLinks, root, cwdOf, gposTick])  // eslint-disable-line react-hooks/exhaustive-deps
  // physics (settings): the cards move on their own until they settle; the places settled at are kept
  const physics = !!graphBase && settings.physics
  const sim = useRef<GraphSim | null>(null), simKey = useRef(''), simRaf = useRef(0)
  const [simPos, setSimPos] = useState<{ pos: Pos; live: boolean } | null>(null)
  const pinKey = `pt.gpin:${root}`
  const simRun = () => {
    if (simRaf.current) return
    const loop = () => {
      const s = sim.current
      if (!s) { simRaf.current = 0; return }
      const live = s.tick() && s.tick()
      setSimPos({ pos: s.positions(), live })
      if (live) { simRaf.current = requestAnimationFrame(loop); return }
      simRaf.current = 0
      try {                                      // settled: kept as the layout's places
        const KEY = `pt.gpos:${root}`, all = JSON.parse(localStorage.getItem(KEY) ?? '{}')
        for (const [id, p] of s.positions()) all[id] = p
        localStorage.setItem(KEY, JSON.stringify(all))
      } catch { /* not kept */ }
    }
    simRaf.current = requestAnimationFrame(loop)
  }
  useEffect(() => {
    if (!physics || !graphBase) { sim.current = null; simKey.current = ''; setSimPos(null); return }
    if (sim.current && simKey.current === graphBase.key) return          // the same cards and links: it goes on as it is
    let pins = new Set<string>()
    try { pins = new Set(JSON.parse(localStorage.getItem(pinKey) ?? '[]')) } catch { /* none */ }
    const start = new Map(graphBase.at), old = sim.current
    if (old) for (const [id, p] of old.positions()) if (start.has(id)) start.set(id, p)
    const s = new GraphSim(graphBase.boxes, graphBase.glinks, start, pins)
    s.reheat(old ? 0.15 : 0.3)
    sim.current = s; simKey.current = graphBase.key
    simRun()
  }, [physics, graphBase, pinKey])  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { cancelAnimationFrame(simRaf.current); simRaf.current = 0 }, [])
  const held = useRef<{ x: number; y: number } | null>(null)
  const groupOfCard = (id: string) => graphBase?.items.find(t => t.id === id)?.group
  const onDragNode = (id: string, phase: 'start' | 'move' | 'end', dx: number, dy: number) => {
    const s = sim.current, group = groupOfCard(id)
    if (!s || !group) return
    if (phase === 'start') { s.hold(group); held.current = s.positions().get(group) ?? null; simRun(); return }
    if (held.current) s.moveHeld(held.current.x + dx, held.current.y + dy)
    if (phase === 'end') { s.drop(); held.current = null; localStorage.setItem(pinKey, JSON.stringify(s.pins())) }
    simRun()
  }
  const onUnpin = (id: string) => {
    const s = sim.current, group = groupOfCard(id)
    if (!s || !group) return
    s.unpin(group); localStorage.setItem(pinKey, JSON.stringify(s.pins())); simRun()
  }
  // (the world's top left stays put while the cards move, so the view doesn't jump when one goes past it)
  const origin = useRef<{ root: string; at: { x: number; y: number } } | null>(null)
  const graphView = useMemo(() => {
    if (!graphBase) return null
    if (origin.current?.root !== root) origin.current = { root, at: graphBase.origin }
    const at = (group: string) => simPos?.pos.get(group) ?? graphBase.at.get(group)!
    const pos = new Map(graphBase.items.map(t => { const p = at(t.group); return [t.id, { x: p.x, y: p.y + 84 }] }))
    return { items: graphBase.items, graph: { pos, links: graphBase.links, origin: physics ? origin.current.at : undefined, live: !!simPos?.live } }
  }, [graphBase, simPos, physics, root])
  const onPlace = (id: string, dx: number, dy: number) => {
    const group = graphView?.items.find(t => t.id === id)?.group, KEY = `pt.gpos:${root}`
    if (!group) return
    try {
      const all = JSON.parse(localStorage.getItem(KEY) ?? '{}'), p = all[group]
      if (!p) return
      all[group] = { x: p.x + dx, y: p.y + dy }
      localStorage.setItem(KEY, JSON.stringify(all)); setGposTick(t => t + 1)
    } catch { /* unreadable: left */ }
  }
  const dirs = useMemo(() => {
    if (!root || !g) return undefined
    const last = new Map<string, string>()
    for (const t of items) if (t.last_ts > (last.get(t.group) ?? '')) last.set(t.group, t.last_ts)
    // every folder shown as it is (a chain of empty ones as one, a/b/c); Work: the columns in the order
    // they were opened (or dragged to)
    return dirTree([...last].map(([group, l]) => ({ group, cwd: cwdOf.get(group) ?? parseNewKey(group.slice(6))?.dir, last: l })), root, false,
      work ? new Map(openList.map((gr, i) => [gr, i])) : undefined)
  }, [items, root, cwdOf, g, isDoc, work, openList])
  const shownRepos = useMemo(() => repos.filter(r => r.groups.some(inRoot)), [repos, inRoot])
  const shownIds = useMemo(() => new Set(items.map(t => t.id)), [items])
  const turnsById = useMemo(() => new Map((g?.turns ?? []).map(t => [t.id, t])), [g])
  const titleOf = useMemo(() => { const m = new Map((g?.trees ?? []).map(t => [t.id, t.title])); return (id: string) => m.get(id) ?? undefined }, [g])
  const kids = useMemo(() => {
    const m = new Map<string, Turn[]>()
    // an agent's own setup turn (Codex's instructions) is skipped: what follows it hangs where it hung
    const byId = new Map((g?.turns ?? []).map(t => [t.id, t]))
    const setup = (t?: Turn) => !!t?.auto && t.role === 'system'
    for (let t of g?.turns ?? []) {
      if (setup(t)) continue
      const p = t.parent ? byId.get(t.parent) : undefined
      if (setup(p)) t = { ...t, parent: p!.parent, spawn: t.spawn ?? p!.spawn }
      if (!t.parent || (!settings.guessedLinks && t.spawn === 'cli?')) continue
      ;(m.get(t.parent) ?? m.set(t.parent, []).get(t.parent)!).push(t)
    }
    return m
  }, [g, settings.guessedLinks])

  const gRef = useRef(g); gRef.current = g
  // each chat's main line (under its title on the canvas). A turn followed only by events not shown (a
  // finished task, an agent's setup) is opened at the last of them: that is where the chat goes on
  const line = useMemo(() => mainLine(g?.turns ?? []), [g])
  const pastEvents = (t: Turn): Turn => {
    for (let ks = line.kids.get(t.id); ks?.length && ks.every(k => k.auto && (!settings.automated || k.role === 'system')); ks = line.kids.get(t.id)) t = ks[0]
    return t
  }
  const pastRef = useRef(pastEvents); pastRef.current = pastEvents
  // the list sidebar (left): the workspace's chats, or its files
  const [listOn, setListOn] = useState(() => localStorage.getItem('pt.list') === '1')
  const [listState, setListState] = useState<ListState>({})          // Work: the file list's folder and unfolded chats (kept in the workspace)
  const toggleList = () => setListOn(v => { localStorage.setItem('pt.list', v ? '0' : '1'); return !v })
  toggleListRef.current = toggleList
  // Work: the workspace's kept canvas, read when it opens (none kept: nothing open, the file list shown)
  useEffect(() => {
    if (!started || !work || !root) return
    let live = true
    setWsLoaded(null)
    getWorkspace(root).then(ws => {
      if (!live) return
      setOpenList(ws?.open ?? []); setListOn(ws?.sidebar ?? true); setListState({ files: ws?.files, unfolded: ws?.unfolded }); setWsLoaded(root)
    }, () => { if (live) { setOpenList([]); setListOn(true); setListState({}); setWsLoaded(root) } })
    return () => { live = false }
  }, [started, work, root])
  // …and kept as it changes (a second after the last change)
  useEffect(() => {
    if (!work || wsLoaded !== root) return
    const t = setTimeout(() => { saveWorkspace(root, { open: openList, sidebar: listOn, ...listState }).then(r => { if (r?.changed) onRefresh() }, () => {}) }, 800)
    return () => clearTimeout(t)
  }, [openList, listOn, listState, wsLoaded, work, root])  // eslint-disable-line react-hooks/exhaustive-deps
  // Work: the note files in .prompt-tree/notes/ are the notes: an edit there shows here within seconds
  // (and a note made here is written there)
  useEffect(() => {
    if (!work || wsLoaded !== root) return
    const tick = () => { if (document.visibilityState === 'visible') syncNotes(root).then(r => { if (r?.changed) onRefresh() }, () => {}) }
    const i = setInterval(tick, 4000)
    addEventListener('focus', tick)
    return () => { clearInterval(i); removeEventListener('focus', tick) }
  }, [work, wsLoaded, root])  // eslint-disable-line react-hooks/exhaustive-deps
  const focusGroup = useRef<string | null>(null)       // Work: opened from the list: show it once it is laid out
  const addToCanvas = (group: string) => {
    focusGroup.current = group
    setOpenList(l => (l.includes(group) ? l : [...l, group]))
  }
  addRef.current = addToCanvas; workRef.current = work

  const closeGroup = useCallback((group: string) => setOpenList(l => l.filter(x => x !== group)), [])
  const moveGroup = useCallback((group: string, target: string, after: boolean) => setOpenList(l => {
    const rest = l.filter(x => x !== group), i = rest.indexOf(target)
    return i < 0 ? [...rest, group] : [...rest.slice(0, i + (after ? 1 : 0)), group, ...rest.slice(i + (after ? 1 : 0))]
  }), [])
  const onOpen = useCallback((turn: Turn, o: OpenOpts) => {
    if ((turn.kind as string) === 'draft' && parseNewKey(turn.id.slice(6))) { openFreshRef.current(turn.id.slice(6)); return }   // a new chat's draft: its chat view again
    if ((turn.kind as string) === 'draft') {         // a draft's ghost card: its chat, at the draft
      const p = gRef.current?.turns.find(t => t.id === turn.parent)
      if (!p) return
      turn = p
      o = { ...o, focus: p.last }
    }
    const end = pastRef.current(turn)
    if (end !== turn) { if (o.focus === turn.last) o = { ...o, focus: end.last }; turn = end }
    setOpen({ ...o, turn, key: ++openKey.current })
    setEntered(o.mode === 'full')
  }, [])
  const onFold = useCallback((id: string, expand: boolean) => setExpanded(prev => {
    const next = new Set(prev)
    if (expand) next.add(id); else next.delete(id)
    return next
  }), [])
  /** The card standing for a turn: its own, or if it is folded away or filtered out, the nearest shown. */
  const shownFor = (id: string): string | null => {
    for (let t = turnsById.get(id); t; t = t.parent ? turnsById.get(t.parent) : undefined) if (shownIds.has(t.id)) return t.id
    for (const queue = [id]; queue.length; ) {       // folded away above a compaction: the compaction below it
      const t = queue.shift()!
      if (shownIds.has(t)) return t
      queue.push(...(kids.get(t) ?? []).map(k => k.id))
    }
    return null
  }
  const focusShown = (id: string, z?: number) => { const s = shownFor(id); return s ? canvas.current?.focus(s, z) ?? null : null }
  const shownRef = useRef(shownFor); shownRef.current = shownFor
  // entering and leaving a chat zoom the canvas itself: in to the card until it is the column's width,
  // out from there to 100 %; `frame` gets the card's screen rect as it goes
  // Leaving a chat goes back to the canvas centred on the card it was left at, at the zoom it was entered
  // from (if that was all the way in, the push that entered it, the usual distance instead)
  const entry = useRef<{ id: string; v: { z: number; cx: number; cy: number } } | null>(null)
  const zoomCanvas = useCallback((turnId: string, dir: 'in' | 'out', zColumn: number, frame: (r: DOMRect, e: number) => void) => {
    const id = shownRef.current(turnId), c = canvas.current
    if (!id || !c) return Promise.resolve(false)
    if (dir === 'in') { entry.current = { id, v: c.centre() }; return c.animate(id, zColumn, 380, frame).then(() => true) }
    const was = entry.current
    entry.current = null
    setEntered(false); c.focus(id, zColumn)
    const z = !was || was.v.z >= 2 ? 1 : was.v.z
    return c.animate(id, z, 460, frame).then(() => true)
  }, [])
  const onLeave = useCallback(() => setEntered(false), [])
  const onClosed = useCallback(() => setOpen(null), [])
  // a prompt sent from a chat finished: reload, and show the chat at the turn its session ends at
  const onSent = useCallback((turnId: string) => {
    getGraph().then(ng => {
      setG(ng)
      const t = ng.turns.find(x => x.id === turnId)
      if (!t) return
      // (a new chat's first turn: now a chat like any other, on the canvas in Work)
      setOpen(o => o && { ...o, turn: t, focus: t.last, from: undefined, fresh: undefined, sent: true, compose: false, key: ++openKey.current })
      if (workRef.current) addRef.current(t.group)
      // (a new chat's title is written a moment after its reply: shown when it is)
    }, () => {})
  }, [])
  // the store changed (a chat running elsewhere, a file edited, a run here): the graph read again, and
  // an open chat whose conversation changed reloads
  useEffect(() => {
    let t = 0, pending = new Set<string>()
    return onStoreChange(trees => {
      for (const x of trees) pending.add(x)
      clearTimeout(t)
      t = window.setTimeout(() => {
        const changed = pending; pending = new Set()
        getGraph().then(ng => {
          setG(ng)
          const groups = new Set(ng.trees.filter(x => changed.has('*') || changed.has(x.id) || x.merged.some(m => changed.has(m))).map(x => x.id))
          // a chat started from the open one (drawn below it), or the one it started from (drawn above), counts too
          const groupOfTurn = new Map(ng.turns.map(x => [x.id, x.group]))
          for (const x of ng.trees) if (x.spawned_by && groups.has(x.id)) groups.add(groupOfTurn.get(x.spawned_by) ?? '')
          for (const x of ng.trees) if (x.spawned_by && groups.has(groupOfTurn.get(x.spawned_by) ?? '')) groups.add(x.id)
          // an open turn that was the end of its line follows it down to its new end (turns written since,
          // e.g. by the same chat running in a terminal: the view shows the path to its turn's last node)
          const had = new Set((gRef.current?.turns ?? []).flatMap(x => (x.parent ? [x.parent] : [])))
          const kidsOf = new Map<string, Turn[]>()
          for (const x of ng.turns) if (x.parent && !x.sticky) (kidsOf.get(x.parent) ?? kidsOf.set(x.parent, []).get(x.parent)!).push(x)
          const tip = (t: Turn) => {
            const seen = new Set<string>()
            for (let ks = kidsOf.get(t.id); ks?.length && !seen.has(t.id); ks = kidsOf.get(t.id)) {
              seen.add(t.id)
              t = ks.find(k => k.tree === t.tree && k.group === t.group) ?? ks.reduce((a, b) => (b.last_ts > a.last_ts ? b : a))
            }
            return t
          }
          const fresh = (o: Open | null) => {
            if (!o || o.fresh) return o
            let nt = ng.turns.find(x => x.id === o.turn.id)
            if (nt && !had.has(nt.id)) nt = tip(nt)
            return nt ? { ...o, turn: nt, rev: groups.has(o.turn.group) ? (o.rev ?? 0) + 1 : o.rev } : o
          }
          setOpen(fresh); setSide(fresh)
        }, () => {})
      }, 60)
    })
  }, [])
  const onRefresh = useCallback(() => getGraph().then(ng => {
    setG(ng)
    setOpen(o => { const t = o && ng.turns.find(x => x.id === o.turn.id); return o && t ? { ...o, turn: t } : o })   // same chat, fresh turns
  }), [])
  useEffect(() => {                                  // test hook: open a turn by id
    (window as any).__ptOpen = (id: string, mode: 'full' | 'half' = 'full') => { const t = turnsById.get(id); if (t) onOpen(t, { mode, from: canvas.current?.rectOf(id) ?? undefined }) }
  }, [turnsById, onOpen])

  const inChat = open?.mode === 'full'
  const split = !!side && open?.mode === 'half'
  /** A card or a list row clicked: beside a chat open in half, it opens in the other half (a split). */
  const openFromOutside = (t: Turn, o: OpenOpts) => {
    if ((t.kind as string) !== 'draft' && open?.mode === 'half' && o.mode === 'full') { setSide({ ...o, from: undefined, mode: 'half', turn: t, key: ++openKey.current }); return }
    onOpen(t, o)
  }
  /** "Open beside" from a sticky note, a branch or a link: the other half. From the main chat, it goes
   *  to half (kept at the turn in view) with the new one beside it; from the second, it replaces the main. */
  const splitFrom = (fromSide: boolean) => (t: Turn, focus?: string, here?: string) => {
    if (fromSide) { setOpen({ mode: 'half', turn: t, focus, key: ++openKey.current }); return }
    setOpen(o => o && (o.mode === 'full' ? { ...o, mode: 'half', focus: here ?? o.focus, from: undefined, compose: false, key: ++openKey.current } : o))
    setEntered(false)
    setSide({ mode: 'half', turn: t, focus, key: ++openKey.current })
  }
  useEffect(() => { if (!open && side) { setOpen(side); setSide(null) } else if (open?.mode === 'full' && side) setSide(null) }, [open, side])
  // a link to a file in a message (an absolute path, ~/…, file://, with :line or #L…): the file opens as a
  // document beside the chat, at that line; not the browser following it back to the canvas
  const openRef = useRef(open); openRef.current = open
  const openFileRef = useRef<(href: string, where?: 'side' | 'full') => Promise<void>>(async () => {})
  openFileRef.current = async (href: string, where: 'side' | 'full' = 'side') => {
    const r = await fetch(`/api/openfile?path=${encodeURIComponent(href)}`).then(x => x.json()).catch(() => ({ error: 'unreachable' }))
    if (r.pdf) { openPdf(r.pdf).catch(() => {}); return }
    if (r.dir) { setOpen(null); setSide(null); pickRoot(r.dir); return }
    if (!r.turn) { if (r.error) console.warn(r.error); return }
    const ng = await getGraph(); setG(ng)
    const t = ng.turns.find(x => x.id === r.turn)
    if (!t) return
    if (openRef.current && where === 'side') splitFrom(false)(t, r.node)
    else setOpen({ mode: 'full', turn: t, focus: r.node, key: ++openKey.current })
  }
  useEffect(() => {
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return
      const a = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null
      const href = a?.getAttribute('href') ?? ''
      if (!a || !/^(\/(?!api\/)|~\/|file:\/\/)/.test(href)) return
      e.preventDefault(); e.stopPropagation()
      openFileRef.current(decodeURI(href))
    }
    document.addEventListener('click', click, true)
    return () => document.removeEventListener('click', click, true)
  }, [])
  /** A PDF in the file list that was never read: read it (its pages' text), then open it. */
  const openPdf = async (path: string) => {
    const { title, pages, ars } = await pageTexts(path)
    if (!pages.length) throw new Error('no pages')
    const r = await importDoc(path, pages, title, ars)
    const ng = await getGraph(); setG(ng)
    const tree = (r as { tree?: string }).tree ?? ng.trees.find(t => t.doc && t.cwd && path.startsWith(t.cwd + '/') && t.title === title)?.id
    if (tree) openGroup(tree)
  }
  useEffect(() => {
    const gr = focusGroup.current
    if (!gr) return
    const first = items.filter(t => t.group === gr).reduce<Item | null>((a, b) => (!a || b.ts < a.ts ? b : a), null)
    if (!first) return
    focusGroup.current = null
    requestAnimationFrame(() => canvas.current?.focus(first.id, 0.9))
  }, [items])
  /** Opened from the list: a chat at its latest turn, a document at its first page. */
  const openGroupFull = (group: string, compose = false, at?: string) => {
    if (group.startsWith('draft:') && parseNewKey(group.slice(6))) { openFreshRef.current(group.slice(6)); return }   // a new chat not sent yet
    const ts = (g?.turns ?? []).filter(t => t.group === group)
    if (!ts.length) return
    // a chat: the end of its main line, the last card under its title (its forks have their own ends)
    const t = (at && ts.find(x => x.id === at)) || (!isDoc.has(group) && line.end(group)) || ts.reduce((a, b) => (isDoc.has(group) && !compose ? (b.ts < a.ts ? b : a) : (b.last_ts > a.last_ts ? b : a)))
    openFromOutside(t, { mode: 'full', from: canvas.current?.rectOf(shownFor(t.id) ?? t.id) ?? undefined, ...(compose ? { compose: true, focus: t.last } : at ? { focus: t.last } : {}) })
  }
  // a click in the list: in a chat (or a split), that chat or document opens in its place; on the
  // canvas, its card is brought into view, and a second click on the same row opens it
  const lastPick = useRef<{ group: string; at: number } | null>(null)
  /** Forked from the list: open at its newest turn, the prompt there set to start a new branch. */
  const forkGroup = (group: string) => {
    const ts = (g?.turns ?? []).filter(t => t.group === group)
    if (!ts.length) return
    const t = line.end(group) ?? ts.reduce((a, b) => (b.last_ts > a.last_ts ? b : a))
    onOpen(t, { mode: 'full', focus: t.last, compose: true, fork: true })
  }
  /** A fork in the list: at its newest turn. On the canvas a first click brings its card into view and a
   *  second (a double click) opens it; in a chat, the first opens it. */
  const openTurn = (t: Turn) => {
    const key = `turn:${t.id}`
    const again = lastPick.current?.group === key && Date.now() - lastPick.current.at < 8000
    lastPick.current = again ? null : { group: key, at: Date.now() }
    const card = !open && !again && shownFor(t.id)
    if (card) { canvas.current?.focus(card, 0.9); return }
    openFromOutside(t, { mode: 'full', focus: t.last })
  }
  /** A chat's card on the canvas: its first (the graph: its only one) */
  const cardOf = (group: string) => (graphView?.items ?? items).filter(t => t.group === group).reduce<Item | null>((a, b) => (!a || b.ts < a.ts ? b : a), null)
  const [litGroup, setLitGroup] = useState<string | null>(null)
  const lit = useMemo(() => (litGroup ? cardOf(litGroup)?.id ?? null : null), [litGroup, graphView, items])  // eslint-disable-line react-hooks/exhaustive-deps
  const openGroup = (group: string, at?: string) => {
    const again = lastPick.current?.group === group && Date.now() - lastPick.current.at < 8000
    lastPick.current = { group, at: Date.now() }
    if (open || again) { lastPick.current = null; openGroupFull(group, false, at); return }
    const card = cardOf(group)
    // the graph: a smooth pan to it, at the zoom it is at (unless that is too far out to read it)
    if (card && graphView) { const z = canvas.current?.view().z ?? 0.6; void canvas.current?.animate(card.id, Math.max(z, 0.35), 420); return }
    if (card) { canvas.current?.focus(card.id, 0.9); return }
    if (work) { addToCanvas(group); return }       // shown once it is laid out
    openGroupFull(group, false, at)
  }
  // the palette's view of things: each conversation's latest activity, and every action by name
  const lastByGroup = useMemo(() => {
    const m = new Map<string, string>()
    for (const t of g?.turns ?? []) if ((m.get(t.group) ?? '') < t.last_ts) m.set(t.group, t.last_ts)
    return m
  }, [g])
  // (a chat not titled yet: by its first prompt)
  const palTrees = useMemo(() => {
    const first = new Map<string, { ts: string; title: string | null }>()
    for (const t of g?.turns ?? []) { const f = first.get(t.group); if (!f || t.ts < f.ts) first.set(t.group, { ts: t.ts, title: t.title }) }
    return (g?.trees ?? []).filter(t => !t.agent || settings.subagents).map(t => (t.title ? t : { ...t, title: first.get(t.id)?.title ?? null }))
  }, [g, settings.subagents])
  const forksOf = (group: string) => forksIn(g?.turns ?? [], group)
  const commands: Command[] = [
    { id: 'new', label: 'New chat', hint: keys.pretty(keys.keyOf('new')), run: () => newRef.current() },
    ...(open ? [{ id: 'close', label: 'Close the chat', hint: 'Esc', run: () => { setOpen(null); setSide(null) } }] : []),
    { id: 'mode', label: work ? 'Switch to Explore (everything in the workspace)' : 'Switch to Work (a blank canvas)', run: () => setWmode(work ? 'explore' : 'work') },
    { id: 'graph', label: gmode ? 'Show as columns' : 'Show as a graph', run: () => setGmode(v => !v) },
    { id: 'list', label: listOn ? 'Hide the file list' : 'Show the file list', hint: keys.pretty(keys.keyOf('list')), run: toggleList },
    { id: 'dark', label: settings.dark ? 'Light mode' : 'Dark mode', run: () => set('dark', !settings.dark) },
    { id: 'settings', label: 'Settings', run: () => setShowSettings(true) },
    { id: 'conn', label: 'Connections (models, API keys, local servers)', run: () => setConnOpen(true) },
    { id: 'keys', label: 'Keyboard shortcuts', run: () => setKeysOpen(true) },
    { id: 'start', label: 'Change workspace folder', run: () => { setOpen(null); setSide(null); setStarted(false) } },
    ...LABELS.map(l => ({ id: `flag:${l.key}`, label: `${settings[l.key] ? 'Turn off' : 'Turn on'}: ${l.label}`, hint: 'Setting', run: () => set(l.key, !settings[l.key]) })),
  ]
  const unit = (inChat ? isDoc.has(open!.turn.group) : docs) ? 'pages' : 'turns'      // what a document's turns are
  const chatHits = inChat && hits ? hits.list.filter(h => turnsById.get(h.id)?.group === open!.turn.group) : null
  const find = useMemo(() => (inChat && hits ? { q: hits.q, ids: new Set(hits.list.map(h => h.id)), step: findStep } : undefined), [inChat, hits, findStep])
  // the search's matches, most relevant first (the server's order), each opened at its turn
  const resultList = (hits?.list ?? []).flatMap(h => { const t = turnsById.get(h.id); return t ? [{ turn: t, snip: h.snip, near: !!(h as { near?: boolean }).near }] : [] })
  const openResult = (t: Turn) => { setResults({ open: false, sel: -1 }); onOpen(t, { mode: 'full', focus: t.first }) }
  const jump = (d: number) => {
    if (open?.mode === 'full') { setFindStep(s => s + d); return }
    const list = (hits?.list ?? []).filter(h => shownIds.has(h.id))
    if (!list.length) return
    const i = (hitAt + d + list.length) % list.length
    setHitAt(i)
    canvas.current?.focus(list[i].id, 0.9)
  }

  if (err) return <div className="boot">Could not load the store: {err}</div>
  if (!g) return <div className="boot">loading…</div>
  const conversations = new Set(items.map(t => t.group)).size
  const chat = open && (
    <ChatView key={open.key} fresh={open.fresh} doc={isDoc.has(open.turn.group)} turn={open.turn} focus={open.focus} from={open.from} mode={open.mode} compose={open.compose} fork={open.fork} rev={open.rev} sent={open.sent} title={g.trees.find(t => t.id === open.turn.group)?.title} turnsById={turnsById} kids={kids} titleOf={titleOf}
      settings={settings} onOpen={onOpen} zoomCanvas={zoomCanvas} onLeave={onLeave} onClosed={onClosed} onSent={onSent} onRefresh={onRefresh} find={find} zen={zenOn} onTimeApi={setChatTime} barSlot={barSlot}
      onSplit={splitFrom(false)} noEsc={split} />
  )
  const sideChat = split && side && (
    <div className="sidepane">
      <ChatView key={side.key} doc={isDoc.has(side.turn.group)} turn={side.turn} focus={side.focus} rev={side.rev} mode="half" title={g.trees.find(t => t.id === side.turn.group)?.title} turnsById={turnsById} kids={kids} titleOf={titleOf}
        settings={settings} zen={zenOn} zoomCanvas={zoomCanvas} onLeave={() => {}} onClosed={() => setSide(null)} onRefresh={onRefresh}
        onOpen={(t, o) => (o.mode === 'full' ? (setSide(null), onOpen(t, o)) : setSide({ ...o, turn: t, key: ++openKey.current }))}
        onSent={turnId => getGraph().then(ng => { setG(ng); const t = ng.turns.find(x => x.id === turnId); if (t) setSide(o => o && { ...o, turn: t, focus: t.last, key: ++openKey.current }) }, () => {})}
        onSplit={splitFrom(true)} />
    </div>
  )
  return (
    <ItemActions onChanged={onRefresh} onFork={forkGroup}>
    <div className={`app${started ? '' : ' starting'}${open?.mode === 'half' ? ' split' : ''}${split ? ' split2' : ''}${gitOn ? ' git' : ''}${zenOn ? ` zen${peek ? ' peek' : ''}` : ''}`}>
      {listOn && started && <ListSidebar docs={docs || work} work={work} root={root} home={home} items={items} trees={g.trees} openGroup={open?.turn.group} openTurn={open?.turn.id} onOpenTurn={openTurn} onCanvas={work ? openSet : undefined}
        columns={work ? columns : undefined} turns={g.turns}
        onOpen={openGroup} onOpenFull={openGroupFull} onOpenFile={(p: string) => openFileRef.current(p, 'full')} onOpenPdf={openPdf} onClose={toggleList} onHover={setLitGroup} showArchived={settings.archived}
        listState={work && wsLoaded === root ? listState : undefined} onListState={setListState} />}
      <div className="panes" ref={panes} style={{ '--split': `${splitAt * 100}%` } as React.CSSProperties}>
      <div className="topbar" ref={sideRoom}>
          <div className="hud">
            <button className={`round small${listOn ? ' on' : ''}`} title={`${work || docs ? 'Files (and the chats in each folder)' : 'All chats in the workspace'} (${keys.pretty(keys.keyOf('list'))})`} onClick={toggleList}>
              <svg viewBox="0 0 24 24" width="17" height="17"><path d="M3.5 7.2c0-1 .8-1.7 1.7-1.7h4.1l2 2.2h7.5c1 0 1.7.8 1.7 1.7v8.4c0 1-.8 1.7-1.7 1.7H5.2c-1 0-1.7-.8-1.7-1.7z" /></svg>
            </button>
            <div className={`searchbox${q ? ' has-q' : ''}`}>
              <span className="glass" title="Search" onMouseDown={e => { e.preventDefault(); (e.currentTarget.nextElementSibling as HTMLInputElement)?.focus() }}>⌕</span>
              <input value={q} placeholder={inChat ? "Search this chat" : docs ? "Search documents" : "Search all chats"} spellCheck={false}
                onChange={e => { setQ(e.target.value); setResults({ open: true, sel: -1 }) }}
                onFocus={() => setResults(r => ({ ...r, open: true }))} onBlur={() => setResults(r => ({ ...r, open: false }))}
                onKeyDown={e => {
                  if (e.key === 'Escape') { setQ(''); (e.target as HTMLInputElement).blur() }
                  const n = Math.min(resultList.length, 30)
                  if (e.key === 'ArrowDown' && n) { e.preventDefault(); setResults({ open: true, sel: (results.sel + 1) % n }) }
                  if (e.key === 'ArrowUp' && n) { e.preventDefault(); setResults({ open: true, sel: (results.sel - 1 + n) % n }) }
                  if (e.key === 'Enter') {
                    if (results.open && results.sel >= 0 && resultList[results.sel]) { openResult(resultList[results.sel].turn); (e.target as HTMLInputElement).blur() }
                    else jump(e.shiftKey ? -1 : 1)
                  }
                }} />
              {results.open && !inChat && resultList.length > 0 && <div className="sresults" onMouseDown={e => e.preventDefault()}>
                {resultList.slice(0, 30).map((r, i) => <div key={r.turn.id} className={`sres${i === results.sel ? ' sel' : ''}${r.near ? ' near' : ''}`}
                  onMouseEnter={() => setResults(x => ({ ...x, sel: i }))} onClick={() => { openResult(r.turn); (document.activeElement as HTMLElement)?.blur() }}>
                  <div className="sres-title">{r.turn.title || '(empty)'}<span className="sres-chat">{titleOf(r.turn.group) ?? ''}</span></div>
                  <div className="sres-snip">{r.near ? 'similar in meaning' : r.snip.split(/(\[[^\]]*\])/).map((x, k) => x.startsWith('[') && x.endsWith(']') ? <mark key={k}>{x.slice(1, -1)}</mark> : x)}</div>
                </div>)}
              </div>}
              {hits && <span className="count" title={semanticNote(hits.semantic)}>{chatHits ? (chatHits.length ? `${chatHits.length} ${unit}` : 'no matches') : hits.list.length ? `${hitAt >= 0 ? `${hitAt + 1} / ` : ''}${hits.list.length} ${unit}` : 'no matches'}
                <span className={`sem${hits.semantic && !hits.semantic.error ? ' on' : ''}`}>{hits.semantic ? (hits.semantic.error ? '≈ !' : hits.semantic.done < hits.semantic.total ? `≈ ${Math.floor(100 * hits.semantic.done / hits.semantic.total)} %` : '≈') : ''}</span></span>}
              {!hits && !inChat && <span className="count" title="What the canvas shows">{reading ? `reading ${reading.name} (${reading.done + 1} / ${reading.total}) · ` : ''}{conversations} {work ? 'open' : docs ? (conversations === 1 ? 'document' : 'documents') : kinds.size === 1 ? (conversations === 1 ? 'conversation' : 'conversations') : (conversations === 1 ? 'item' : 'items')} · {items.filter(t => (t.kind as string) !== 'draft').length} {unit}</span>}
              {q && <button className="clear" title="Clear (Esc)" onClick={() => setQ('')}>×</button>}
              {!work && !inChat && <KindFilter kinds={kinds} set={setKinds} />}
            </div>
          </div>
          <div className="tb-mid" ref={setBarSlot}>
            {!open || open.mode !== 'full' ? <RootPicker root={root} home={home} docs={!work && kinds.has('pdf')} cwds={[...cwdOf.values()]} onPick={pickRoot} onNew={newIn_} /> : null}
          </div>
          <div className="corner">
            {!inChat && <ModeSwitch mode={wmode} set={setWmode} />}
            {!inChat && <button className={`round viewtog${gmode ? ' graph' : ''}`} title={gmode ? 'Columns: each chat or document a column (now: the graph)' : 'Graph: one card per chat or document, wired by what links them (now: columns)'}
              onClick={() => setGmode(v => !v)}>
              {!gmode
                ? <svg viewBox="0 0 24 24" width="18" height="18"><circle cx="6" cy="7" r="2.4" /><circle cx="18" cy="6" r="2.4" /><circle cx="12" cy="17.5" r="2.4" /><path d="M8.2 8.3 10.4 15.4M15.9 7.6 13.4 15.5M8.4 6.8 15.6 6.2" /></svg>
                : <svg viewBox="0 0 24 24" width="18" height="18"><rect x="3.5" y="4" width="4.6" height="16" rx="1.2" /><rect x="9.7" y="4" width="4.6" height="11" rx="1.2" /><rect x="15.9" y="4" width="4.6" height="13.5" rx="1.2" /></svg>}
            </button>}
            {open && <button className={`round${zen ? ' on' : ''}`} title="Zen mode: the chrome slides away (back at the top edge), no wires" onClick={() => setZen(z => !z)}>
              <svg viewBox="0 0 24 24" width="18" height="18" className="zen-ic"><circle cx="12" cy="12" r="9" strokeWidth="2.2" /><circle cx="12" cy="12" r="5.6" strokeWidth="1.4" /><circle cx="12" cy="12" r="2.4" strokeWidth=".8" /></svg>
            </button>}
            <button className={`round${settings.gitSidebar ? ' on' : ''}`} title="Git history" onClick={() => set('gitSidebar', !settings.gitSidebar)}>
              <svg viewBox="0 0 24 24" width="18" height="18"><circle cx="7" cy="5.5" r="2" /><circle cx="7" cy="18.5" r="2" /><circle cx="17" cy="8.5" r="2" /><path d="M7 7.5v9M17 10.5c0 4-10 2.5-10 6" /></svg>
            </button>
            <button className={`round${settings.timeline ? ' on' : ''}`} title="Show timestamp ruler" onClick={() => set('timeline', !settings.timeline)}>
              <svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
            </button>
            <button ref={settingsButton} className={`round${showSettings ? ' on' : ''}`} title="Settings" onClick={() => setShowSettings(s => !s)}>
              <svg viewBox="0 0 24 24" width="19" height="19"><path d={GEAR} /><circle cx="12" cy="12" r="3.2" /></svg>
            </button>
          </div>
          {showSettings && (
            <div className="settings" ref={settingsPane}>
              <div className="settings-head"><b>Settings</b>
                <button className={`theme${settings.dark ? ' dark' : ''}`} role="switch" aria-checked={settings.dark} title={settings.dark ? 'Dark mode (click for light)' : 'Light mode (click for dark)'}
                  onClick={() => set('dark', !settings.dark)}>{SUN}{MOON}<span className="tknob" /></button>
              </div>
              <div className="seg-row"><span className="slabel">New prompts</span><DefaultNew value={settings.defaultNew} set={v => set('defaultNew', v)} /></div>
              {flag('foldWork')}
              {flag('expandCompacted')}
              {flag('subagents')}
              {flag('checks')}
              {flag('archived')}
              {docs && flag('citations')}
              <div className="seg-row"><span className="slabel">Keyboard shortcuts</span><button className="keys-open" onClick={() => setKeysOpen(true)}>View and change…</button></div>
              <div className="settings-sec">Appearance</div>
              <div className="seg-row"><span className="slabel">Minimap density</span>
                <span className="seg">{([[false, 'Compact'], [true, 'Big visuals']] as const).map(([v, l]) =>
                  <button key={l} className={settings.railVisuals === v ? 'on' : ''} onClick={() => set('railVisuals', v)}>{l}</button>)}</span>
              </div>
              {flag('hoverPreview')}
              {flag('dotGrid')}
              {flag('previews')}
              {settings.previews && <div className="kinds">
                {KINDS.map(k => <label key={k.key}><input type="checkbox" checked={settings[k.key]} onChange={e => set(k.key, e.target.checked)} />{k.label}</label>)}
              </div>}
              <details className="advanced" onToggle={e => setConnOpen((e.currentTarget as HTMLDetailsElement).open)}>
                <summary>Connections</summary>
                {connOpen && <Connections />}
              </details>
              <details className="advanced">
                <summary>Advanced</summary>
                {LABELS.filter(l => l.advanced).map(l => <Switch key={l.key} label={l.label} hint={l.hint} on={settings[l.key]} set={v => set(l.key, v)} />)}
              </details>
              <div className="shint keys">scroll to pan · pinch or ⌘-scroll to zoom · zoom into a card to enter it · pinch out, Esc or click the background to leave · f to fit · 1 for 100 %</div>
            </div>
          )}
      </div>
      {open?.mode === 'half' && chat}
      {open?.mode === 'half' && <div className="splitter" title="Drag to resize; double-click for half and half" onPointerDown={dragSplit} onDoubleClick={() => setSplitAt(0.5)} />}
      <div className="stage">
        <Canvas scope={`${view}:${root}${gmode ? ':graph' : ''}`} items={graphView?.items ?? items} graph={graphView?.graph} extraStamps={gitStamps} commitsByTurn={commitsByTurn} onCommit={openDiff} trees={g.trees} settings={settings} selected={open?.turn.id} lit={open ? null : lit} entered={entered} api={canvas} forksOf={forksOf}
          onOpen={openFromOutside} onFold={onFold} dirs={graphView ? undefined : dirs} onDir={pickRoot} cites={graphView ? undefined : cites}
          onCloseGroup={work ? closeGroup : undefined} onMoveGroup={work && !graphView ? moveGroup : undefined} onOpenGroup={g => openGroupFull(g, true)} onPlace={graphView ? onPlace : undefined} onDragNode={physics ? onDragNode : undefined} onUnpin={physics ? onUnpin : undefined} topPad={open?.mode === 'half' ? 6 : 58} />
        {sideChat}
        {started && work && !columns.length && !open && wsLoaded === root && <EmptyHint />}
        {!started && <div className="startup">
          <ModeSwitch mode={wmode} set={setWmode} big />
          <RootPicker root={root} home={home} docs={false} cwds={[...cwdOf.values()]} onPick={pickRoot} onNew={newIn_} onStart={() => setStarted(true)} />
        </div>}
        {open?.mode === 'full' && chat}
        {keysOpen && <KeysDialog onClose={() => setKeysOpen(false)} />}
        <PageViewer />
        <BugButton hidden={zenOn} ctx={{ mode: wmode, view, dark: !!settings.dark, zen: zenOn, open: open?.mode ?? 'none', columns: openList.length, graph: !!graphView }} />
        {pal && <Palette trees={palTrees} last={lastByGroup} home={home} only={pal === 'items' ? 'items' : undefined} commands={commands}
          onTree={id => { if (work && !open) addToCanvas(id); openGroupFull(id) }} onDir={d => { setOpen(null); setSide(null); pickRoot(d) }} onClose={() => setPal(null)} />}
        {diff && <DiffView sha={diff.sha} text={diff.text} onClose={() => setDiff(null)} />}
      </div>
      </div>
      {gitOn && (
        <GitSidebar api={inChat && chatTime ? chatTimeRef : canvas} timeline={settings.timeline} repos={shownRepos} home={home} repo={repo.root} pinned={repo.pinned} commits={commits} error={gitErr}
          turnsById={turnsById} groupTitle={gid => g.trees.find(t => t.id === gid)?.title ?? gid} selected={diff?.sha ?? null}
          onRepo={onRepo} focus={inChat ? { group: open!.turn.group, cwd: cwdOf.get(open!.turn.group) } : undefined} onCommit={openDiff} onTurn={id => focusShown(id)} onClose={() => set('gitSidebar', false)} />
      )}
    </div>
    </ItemActions>
  )
}
