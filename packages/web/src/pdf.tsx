// PDFs, drawn in the browser by pdf.js: thumbnails for the canvas's page cards (queued, cached as
// images), the page itself in a chat with a text layer over it (so a passage can be selected, asked
// about or noted, and stays highlighted), and the pages' text for importing a document.
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { pdfUrl } from './api.ts'
import { layoutOf, need, useLayoutVersion } from './pagework.ts'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

// open documents: the dozen used last stay open; older ones idle for a minute are closed (memory)
const docs = new Map<string, Promise<pdfjs.PDFDocumentProxy>>()
const used = new Map<string, number>()
export function getDoc(path: string) {
  let d = docs.get(path)
  used.set(path, Date.now())
  if (!d) {
    // font names (fontExtraProperties) tell math from text, for the page's layout
    d = pdfjs.getDocument({ url: pdfUrl(path), fontExtraProperties: true }).promise
    d.catch(() => docs.delete(path))
    docs.set(path, d)
    if (docs.size > 12) {
      const old = [...used].filter(([p, t]) => p !== path && Date.now() - t > 60_000).sort((a, b) => a[1] - b[1])
      for (const [p] of old.slice(0, docs.size - 12)) { docs.get(p)?.then(x => x.loadingTask.destroy(), () => {}); docs.delete(p); used.delete(p) }
    }
  }
  return d
}

/** Each page's text, in reading order (lines kept). */
export async function pageTexts(path: string): Promise<{ title?: string; pages: string[]; ars: number[] }> {
  const doc = await getDoc(path)
  const pages: string[] = [], ars: number[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const pg = await doc.getPage(i), v = pg.getViewport({ scale: 1 })
    ars.push(v.height / v.width)                     // a slide is wide, a manuscript page tall: cards follow
    const tc = await pg.getTextContent()
    pages.push(tc.items.map(it => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join('').replace(/[ \t]+\n/g, '\n').trim())
  }
  const info = (await doc.getMetadata().catch(() => null))?.info as { Title?: string } | undefined
  return { title: info?.Title?.trim() || undefined, pages, ars }
}

// thumbnails. A page drawn before comes from the server as a plain image (/api/thumb). Else pdf.js
// draws it here, on the main thread, so: two at a time, newest request first; only while the canvas is
// still (a pan or zoom waits for it to stop); a request whose card scrolled away first is dropped; the
// JPEG is encoded off the thread (toBlob) and sent to the server to keep.
let lastMove = 0
/** The canvas moved: drawing waits until it has been still for a moment. */
export const markMoving = () => { lastMove = performance.now() }
const STILL = 160
const thumbs = new Map<string, Promise<string>>()          // insertion order = age; the oldest are let go
const THUMBS_KEPT = 300
interface Job { run: () => void; dead: boolean }
const queue: Job[] = []
let busy = 0, wake = 0
const next = () => {
  const wait = lastMove + STILL - performance.now()
  if (wait > 0) { if (!wake) wake = window.setTimeout(() => { wake = 0; next() }, wait + 10); return }
  while (busy < 2 && queue.length) {
    const j = queue.pop()!
    if (j.dead) continue
    busy++; j.run()
  }
}
const toB64 = (b: Blob) => new Promise<string>(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.readAsDataURL(b) })
const thumbSrv = (path: string, page: number, width: number) => `/api/thumb?path=${encodeURIComponent(path)}&page=${page}&w=${width}`
/** Draw a page here (the server had none): an object URL. `cancel` drops it if it hasn't started. */
function drawThumb(path: string, page: number, width: number): { p: Promise<string>; cancel: () => void } {
  const k = `${path}#${page}@${width}`
  const have = thumbs.get(k)
  if (have) return { p: have, cancel: () => {} }
  let job: Job | undefined
  const p = new Promise<string>((ok, bad) => {
    job = { dead: false, run: async () => {
      try {
        const pg = await (await getDoc(path)).getPage(page)
        const v = pg.getViewport({ scale: width / pg.getViewport({ scale: 1 }).width })
        const c = document.createElement('canvas')
        c.width = Math.ceil(v.width); c.height = Math.ceil(v.height)
        await pg.render({ canvas: c, viewport: v }).promise
        const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.82))
        if (!blob) throw new Error('could not draw')
        ok(URL.createObjectURL(blob))
        toB64(blob).then(jpeg => fetch('/api/thumb', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, page, w: width, jpeg }) })).catch(() => {})
      } catch (e) { thumbs.delete(k); bad(e) } finally { busy--; next() }
    } }
    queue.push(job)
  })
  thumbs.set(k, p)
  p.catch(() => {})
  while (thumbs.size > THUMBS_KEPT) {
    const [k0, old] = thumbs.entries().next().value!
    thumbs.delete(k0); old.then(u => URL.revokeObjectURL(u), () => {})
  }
  next()
  return { p, cancel: () => { if (job && !job.dead && queue.includes(job)) { job.dead = true; thumbs.delete(k) } } }
}

/** How wide the thumbnails around should be drawn (the canvas sets it from its zoom: small when far out). */
export const ThumbW = createContext(400)

/** A page's thumbnail as an image URL: the server draws it (natively), else the browser does. */
export function thumb(path: string, page: number, width = 400): Promise<string> {
  const u = thumbSrv(path, page, width)
  return new Promise(ok => { const im = new Image(); im.onload = () => ok(u); im.onerror = () => ok(drawThumb(path, page, width).p as unknown as string); im.src = u })
    .then(x => x as string)
}

/** A page's thumbnail (on a card, in the minimap, in a preview): an image the server draws, at the width
 *  the zoom calls for; the one shown stays until a sharper one has loaded. If the server can't draw
 *  (no renderer), the browser draws it with pdf.js. */
export function PdfThumb({ path, page }: { path: string; page: number }) {
  const width = useContext(ThumbW)
  const url = thumbSrv(path, page, width)
  const [shown, setShown] = useState<string | null>(null)
  const [draw, setDraw] = useState(false)
  const [err, setErr] = useState(false)
  useEffect(() => {
    if (draw) return
    let live = true
    const im = new Image()
    im.decoding = 'async'
    im.onload = () => { if (live) setShown(url) }
    im.onerror = () => { if (live) setDraw(true) }
    im.src = url
    return () => { live = false; if (!im.complete) im.src = '' }       // scrolled away first: the server drops it
  }, [url, draw])
  useEffect(() => {
    if (!draw) return
    let live = true
    const { p, cancel } = drawThumb(path, page, width)
    p.then(s => live && setShown(s), () => live && setErr(true))
    return () => { live = false; cancel() }
  }, [path, page, width, draw])
  if (err) return <div className="vfile">📄 page {page} (could not be read)</div>
  return shown ? <img className="vimg pdfthumb" src={shown} alt={`page ${page}`} draggable={false} decoding="async" />
    : <div className="pdfthumb wait">p. {page}</div>
}

// ---- links in a page (citations, cross-references, URLs) --------------------------------------------

/** Where a document's own pages are: what an internal link does (go there, or open it beside). */
export const PdfNav = createContext<{ goto: (page: number, frac: number) => void; split?: (page: number, frac: number) => void } | null>(null)

interface Link { x: number; y: number; w: number; h: number; url?: string; to?: { page: number; frac: number } }

/** A link's target: its page and how far down it the place is (0 top, 1 bottom). */
async function resolveDest(doc: pdfjs.PDFDocumentProxy, dest: unknown): Promise<{ page: number; frac: number } | undefined> {
  try {
    const d = typeof dest === 'string' ? await doc.getDestination(dest) : dest
    if (!Array.isArray(d) || !d.length) return undefined
    const idx = typeof d[0] === 'number' ? d[0] : await doc.getPageIndex(d[0])
    const pg = await doc.getPage(idx + 1), [, , , top] = pg.view   // view: [x0, y0, x1, y1] (y up)
    const kind = (d[1] as { name?: string })?.name
    const y = kind === 'XYZ' ? d[3] : kind === 'FitH' || kind === 'FitBH' ? d[2] : kind === 'FitR' ? d[5] : null
    return { page: idx + 1, frac: typeof y === 'number' ? Math.max(0, Math.min(1, (top - y) / (top - pg.view[1]))) : 0 }
  } catch { return undefined }
}

const crops = new Map<string, Promise<string>>()
/** A strip of a page around a place in it, as an image (for a link's hover card). */
function crop(path: string, page: number, frac: number, width = 460, height = 230): Promise<string> {
  const k = `${path}#${page}:${frac.toFixed(3)}`
  let c = crops.get(k)
  if (!c) {
    c = (async () => {
      const p = await (await getDoc(path)).getPage(page)
      // the page without most of its side margins (a text column's width), at twice the card's pixels
      const M = 0.1, v = p.getViewport({ scale: (width * 2) / ((1 - 2 * M) * p.getViewport({ scale: 1 }).width) })
      const full = document.createElement('canvas')
      full.width = Math.ceil(v.width); full.height = Math.ceil(v.height)
      await p.render({ canvas: full, viewport: v }).promise
      const out = document.createElement('canvas')
      out.width = width * 2; out.height = height * 2
      const y0 = Math.max(0, Math.min(full.height - out.height, frac * full.height - 24))
      out.getContext('2d')!.drawImage(full, Math.round(M * full.width), y0, out.width, out.height, 0, 0, out.width, out.height)
      return out.toDataURL('image/png')
    })()
    c.catch(() => crops.delete(k))
    crops.set(k, c)
  }
  return c
}

/** The hover card of an internal link: the place it points to, like a footnote. Click goes there; ◫
 *  opens it beside. */
function LinkCard({ path, link, at, onEnter, onLeave }: { path: string; link: Link; at: DOMRect; onEnter: () => void; onLeave: () => void }) {
  const nav = useContext(PdfNav)
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => { let live = true; crop(path, link.to!.page, link.to!.frac).then(s => live && setSrc(s), () => {}); return () => { live = false } }, [path, link])
  const W = 460, below = at.bottom + 250 < innerHeight
  const left = Math.max(8, Math.min(innerWidth - W - 8, at.left + at.width / 2 - W / 2))
  return createPortal(
    <div className="linkcard" style={{ left, top: below ? at.bottom + 6 : undefined, bottom: below ? undefined : innerHeight - at.top + 6, width: W }}
      onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <div className="lc-head"><span>p. {link.to!.page}</span>
        {nav?.split && <button title="Open beside: in the other half of the screen" onClick={() => nav.split!(link.to!.page, link.to!.frac)}>◫</button>}
      </div>
      <div className="lc-body" onClick={() => nav?.goto(link.to!.page, link.to!.frac)} title="Go there">
        {src ? <img src={src} alt="" /> : <div className="lc-wait">…</div>}
      </div>
    </div>, document.body)
}

function LinkLayer({ path, links }: { path: string; links: Link[] }) {
  const nav = useContext(PdfNav)
  const [hover, setHover] = useState<{ link: Link; at: DOMRect } | null>(null)
  const timer = useRef(0)
  const show = (link: Link, el: HTMLElement) => { clearTimeout(timer.current); timer.current = window.setTimeout(() => setHover({ link, at: el.getBoundingClientRect() }), 250) }
  const hide = () => { clearTimeout(timer.current); timer.current = window.setTimeout(() => setHover(null), 220) }
  const keep = () => clearTimeout(timer.current)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <div className="linkLayer">
      {links.map((l, i) => l.url
        ? <a key={i} href={l.url} target="_blank" rel="noopener noreferrer" title={l.url} style={{ left: l.x, top: l.y, width: l.w, height: l.h }} onClick={e => e.stopPropagation()} />
        : <a key={i} role="link" style={{ left: l.x, top: l.y, width: l.w, height: l.h }}
            onMouseEnter={e => show(l, e.currentTarget)} onMouseLeave={hide}
            onClick={e => { e.stopPropagation(); e.preventDefault(); setHover(null); nav?.goto(l.to!.page, l.to!.frac) }} />)}
      {hover?.link.to && <LinkCard path={path} link={hover.link} at={hover.at} onEnter={keep} onLeave={hide} />}
    </div>
  )
}

// ---- equations in a page: hover shows its box and </>, which copies it as LaTeX (MinerU, local) -----

const latexCache = new Map<string, Promise<string>>()
function EqLayer({ path, page, host }: { path: string; page: number; host: React.RefObject<HTMLDivElement | null> }) {
  useLayoutVersion()
  useEffect(() => need(path, page), [path, page])
  const eqs = (layoutOf(path, page)?.regions ?? []).filter(r => r.k === 'eq')
  const [at, setAt] = useState(-1)
  const [state, setState] = useState<{ i: number; s: 'busy' | 'done' | string } | null>(null)
  useEffect(() => {
    const el = host.current
    if (!el || !eqs.length) return
    const move = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest?.('.eqcopy')) return
      const b = el.getBoundingClientRect(), x = (e.clientX - b.left) / b.width, y = (e.clientY - b.top) / b.height
      const i = eqs.findIndex(r => x >= r.x - 0.01 && x <= r.x + r.w + 0.01 && y >= r.y - 0.006 && y <= r.y + r.h + 0.006)
      setAt(i)
    }
    const leave = (e: MouseEvent) => { if (!(e.relatedTarget as HTMLElement | null)?.closest?.('.eqcopy')) setAt(-1) }
    el.addEventListener('mousemove', move); el.addEventListener('mouseleave', leave)
    return () => { el.removeEventListener('mousemove', move); el.removeEventListener('mouseleave', leave) }
  }, [host, eqs.length, eqs.map(r => r.y).join()])   // eslint-disable-line react-hooks/exhaustive-deps
  const copy = (i: number) => {
    const r = eqs[i], key = `${path}#${page}:${r.x},${r.y}`
    setState({ i, s: 'busy' })
    let pr = latexCache.get(key)
    if (!pr) {
      pr = fetch('/api/eqlatex', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, page, box: [r.x, r.y, r.w, r.h] }) })
        .then(async res => { const j = await res.json(); if (!j.latex) throw new Error(j.error ?? 'no LaTeX'); return j.latex as string })
      latexCache.set(key, pr)
      pr.catch(() => latexCache.delete(key))
    }
    pr.then(async tex => { await navigator.clipboard.writeText(tex).catch(() => {}); setState({ i, s: 'done' }); setTimeout(() => setState(st => (st?.i === i && st.s === 'done' ? null : st)), 2200) },
      e => setState({ i, s: (e as Error).message }))
  }
  const show = new Set([at, state?.i ?? -1].filter(i => i >= 0 && i < eqs.length))
  return <>{[...show].map(i => {
    const r = eqs[i], st = state?.i === i ? state.s : null
    return (
      <div key={i} className="eqbox" style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}>
        <button className={`eqcopy${st && st !== 'busy' && st !== 'done' ? ' err' : ''}`} disabled={st === 'busy'}
          title={st && st !== 'busy' && st !== 'done' ? st : 'Copy as LaTeX (read by MinerU on this machine; a few seconds the first time on a page)'}
          onMouseLeave={e => { if (!host.current?.contains(e.relatedTarget as Node)) setAt(-1) }}
          onClick={e => { e.stopPropagation(); copy(i) }}>
          {st === 'busy' ? '…' : st === 'done' ? '✓ copied' : st ? '⚠' : '</>'}
        </button>
      </div>
    )
  })}</>
}

/** A page at the width of its column, with its text selectable over it. */
export function PdfPage({ path, page }: { path: string; page: number }) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const text = useRef<HTMLDivElement>(null)
  const [err, setErr] = useState<string | null>(null)
  const [w, setW] = useState(0)
  const [links, setLinks] = useState<Link[]>([])
  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.round(el.clientWidth)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    if (!w) return
    let live = true, task: { cancel: () => void } | null = null, layer: pdfjs.TextLayer | null = null
    ;(async () => {
      try {
        const p = await (await getDoc(path)).getPage(page)
        if (!live) return
        const scale = w / p.getViewport({ scale: 1 }).width
        const v = p.getViewport({ scale }), dpr = devicePixelRatio || 1
        const c = canvas.current!, t = text.current!
        c.width = Math.ceil(v.width * dpr); c.height = Math.ceil(v.height * dpr)
        c.style.width = `${v.width}px`; c.style.height = `${v.height}px`
        box.current!.style.height = `${v.height}px`
        const r = p.render({ canvas: c, viewport: v, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined })
        task = r
        t.replaceChildren()
        t.style.setProperty('--scale-factor', String(scale)); t.style.setProperty('--total-scale-factor', String(scale))
        layer = new pdfjs.TextLayer({ textContentSource: p.streamTextContent(), container: t, viewport: v })
        await Promise.all([r.promise, layer.render()])
        // its links: where each is on the page, and where it goes
        const doc = await getDoc(path)
        const ann = (await p.getAnnotations({ intent: 'display' })).filter((a: any) => a.subtype === 'Link' && (a.url || a.dest))
        const ls = await Promise.all(ann.map(async (a: any): Promise<Link | null> => {
          const [x1, y1] = v.convertToViewportPoint(a.rect[0], a.rect[1]), [x2, y2] = v.convertToViewportPoint(a.rect[2], a.rect[3])
          const box = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
          if (a.url) return /^(https?|mailto):/i.test(a.url) ? { ...box, url: a.url } : null
          const to = await resolveDest(doc, a.dest)
          return to ? { ...box, to } : null
        }))
        if (live) setLinks(ls.filter((l): l is Link => !!l))
      } catch (e) { if (live && (e as Error).name !== 'RenderingCancelledException') setErr((e as Error).message) }
    })()
    return () => { live = false; task?.cancel(); layer?.cancel() }
  }, [path, page, w])
  return (
    <div className="pdfpage" ref={box}>
      <canvas ref={canvas} />
      <div className="textLayer" ref={text} />
      {links.length > 0 && <LinkLayer path={path} links={links} />}
      <EqLayer path={path} page={page} host={box} />
      {err && <div className="pdferr">{err}</div>}
    </div>
  )
}
