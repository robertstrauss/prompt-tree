// PDFs, drawn in the browser by pdf.js: thumbnails for the canvas's page cards (queued, cached as
// images), the page itself in a chat with a text layer over it (so a passage can be selected, asked
// about or noted, and stays highlighted), and the pages' text for importing a document.
import { useEffect, useRef, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { pdfUrl } from './api.ts'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const docs = new Map<string, Promise<pdfjs.PDFDocumentProxy>>()
export function getDoc(path: string) {
  let d = docs.get(path)
  if (!d) {
    d = pdfjs.getDocument({ url: pdfUrl(path) }).promise
    d.catch(() => docs.delete(path))
    docs.set(path, d)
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

// thumbnails: two at a time, newest request first (the ones on screen now)
const thumbs = new Map<string, Promise<string>>()
const queue: (() => void)[] = []
let busy = 0
const next = () => { while (busy < 2 && queue.length) { busy++; queue.pop()!() } }
export function thumb(path: string, page: number, width = 640): Promise<string> {
  const k = `${path}#${page}@${width}`
  let t = thumbs.get(k)
  if (!t) {
    t = new Promise<string>((ok, bad) => queue.push(async () => {
      try {
        const p = await (await getDoc(path)).getPage(page)
        const v = p.getViewport({ scale: width / p.getViewport({ scale: 1 }).width })
        const c = document.createElement('canvas')
        c.width = Math.ceil(v.width); c.height = Math.ceil(v.height)
        await p.render({ canvas: c, viewport: v }).promise
        ok(c.toDataURL('image/jpeg', 0.82))
      } catch (e) { thumbs.delete(k); bad(e) } finally { busy--; next() }
    }))
    thumbs.set(k, t)
    next()
  }
  return t
}

/** A page's thumbnail (on a card, in the minimap). */
export function PdfThumb({ path, page }: { path: string; page: number }) {
  const [src, setSrc] = useState<string | null>(null)
  const [err, setErr] = useState(false)
  useEffect(() => {
    let live = true
    thumb(path, page).then(s => live && setSrc(s), () => live && setErr(true))
    return () => { live = false }
  }, [path, page])
  if (err) return <div className="vfile">📄 page {page} (could not be read)</div>
  return src ? <img className="vimg pdfthumb" src={src} alt={`page ${page}`} draggable={false} /> : <div className="pdfthumb wait">p. {page}</div>
}

/** A page at the width of its column, with its text selectable over it. */
export function PdfPage({ path, page }: { path: string; page: number }) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const text = useRef<HTMLDivElement>(null)
  const [err, setErr] = useState<string | null>(null)
  const [w, setW] = useState(0)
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
      } catch (e) { if (live && (e as Error).name !== 'RenderingCancelledException') setErr((e as Error).message) }
    })()
    return () => { live = false; task?.cancel(); layer?.cancel() }
  }, [path, page, w])
  return (
    <div className="pdfpage" ref={box}>
      <canvas ref={canvas} />
      <div className="textLayer" ref={text} />
      {err && <div className="pdferr">{err}</div>}
    </div>
  )
}
