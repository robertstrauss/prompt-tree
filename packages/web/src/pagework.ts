// Page work for documents: each page's layout (figures, tables, equations, first line; layout.ts) and
// the crops of those regions that cards show. Nothing reads the whole library: the canvas says which
// pages are near the screen (its cards on screen, then those within half a screen around it) and only
// those are read, nearest first, two at a time; a page that scrolls away before its turn is dropped
// from the queue. Layouts found are kept on the server, so a page is read once.
import { useEffect, useState, useSyncExternalStore } from 'react'
import * as pdfjs from 'pdfjs-dist'
import { extractPage, LAYOUT_V, type PageLayout, type Region } from './layout.ts'
import { getDoc } from './pdf.tsx'

const known = new Map<string, Map<number, PageLayout>>()     // path → page → layout
const loaded = new Map<string, Promise<void>>()             // the server's kept layouts, fetched once per PDF

// ---- the store, and its version for React --------------------------------------------------------
let version = 0, bump = 0
const subs = new Set<() => void>()
const changed = () => {
  if (bump) return
  bump = window.setTimeout(() => { bump = 0; version++; subs.forEach(f => f()) }, 120)   // a batch at a time
}
export const useLayoutVersion = () => useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f) }, () => version)
export const layoutOf = (path: string, page: number): PageLayout | undefined => known.get(path)?.get(page)

function load(path: string): Promise<void> {
  let l = loaded.get(path)
  if (!l) {
    l = fetch(`/api/doclayout?v=${LAYOUT_V}&path=${encodeURIComponent(path)}`).then(r => r.json()).then(j => {
      const m = known.get(path) ?? known.set(path, new Map()).get(path)!
      for (const [k, v] of Object.entries(j.pages ?? {})) if (!m.has(+k)) m.set(+k, v as PageLayout)
      if (Object.keys(j.pages ?? {}).length) changed()
    }, () => {})
    loaded.set(path, l)
  }
  return l
}

// layouts found here go back to the server, a PDF's at a time, a second after the last
const unsaved = new Map<string, Record<number, PageLayout>>()
let saveT = 0
const save = (path: string, page: number, L: PageLayout) => {
  ;(unsaved.get(path) ?? unsaved.set(path, {}).get(path)!)[page] = L
  clearTimeout(saveT)
  saveT = window.setTimeout(() => {
    for (const [p, pages] of unsaved) fetch('/api/doclayout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: p, v: LAYOUT_V, pages }) }).catch(() => {})
    unsaved.clear()
  }, 1000)
}

// ---- the queue -----------------------------------------------------------------------------------
interface Job { key: string; pri: number; run: () => Promise<void> }
const MAX = 2
let busy = 0
let wanted: { path: string; page: number; pri: number }[] = []
const priOf = new Map<string, number>()                     // `${path}#${page}` → its place (lower first)
const urgent = new Set<string>()                            // pages open in a chat: before everything
const crops: Job[] = []
const running = new Set<string>()
const failed = new Set<string>()

/** The pages near the screen now, `pri` lower first (on screen, then nearest). Replaces the last list. */
export function want(list: { path: string; page: number; pri: number }[]) {
  wanted = [...list].sort((a, b) => a.pri - b.pri)
  priOf.clear()
  for (const w of wanted) priOf.set(`${w.path}#${w.page}`, w.pri)
  for (const p of new Set(wanted.map(w => w.path))) void load(p)
  pump()
}

/** A page open in a chat: its layout, soon. */
export function need(path: string, page: number) {
  if (layoutOf(path, page)) return
  urgent.add(`${path}#${page}`)
  pump()
}

function nextJob(): Job | null {
  const layoutJob = (path: string, page: number, pri: number): Job => ({ key: `L${path}#${page}`, pri, run: () => readPage(path, page) })
  const free = (path: string, page: number) => !layoutOf(path, page) && !running.has(`L${path}#${page}`) && !failed.has(`${path}#${page}`)
  for (const k of urgent) {
    const i = k.lastIndexOf('#'), path = k.slice(0, i), page = +k.slice(i + 1)
    if (!free(path, page)) { if (layoutOf(path, page) || failed.has(k)) urgent.delete(k); continue }
    return layoutJob(path, page, -2)
  }
  const w = wanted.find(w => free(w.path, w.page))
  const c = crops.reduce<Job | null>((b, j) => (!b || j.pri < b.pri ? j : b), null)
  if (c && (!w || c.pri <= w.pri)) { crops.splice(crops.indexOf(c), 1); return c }
  return w ? layoutJob(w.path, w.page, w.pri) : null
}

function pump() {
  while (busy < MAX) {
    const j = nextJob()
    if (!j) return
    busy++; running.add(j.key)
    j.run().catch(() => {}).finally(() => { busy--; running.delete(j.key); pump() })
  }
}

async function readPage(path: string, page: number) {
  await load(path)
  if (layoutOf(path, page)) return
  try {
    const p = await (await getDoc(path)).getPage(page)
    const L = await extractPage(p, pdfjs.OPS as unknown as Record<string, number>)
    ;(known.get(path) ?? known.set(path, new Map()).get(path)!).set(page, L)
    save(path, page, L)
    changed()
  } catch { failed.add(`${path}#${page}`) }
}

// ---- crops ---------------------------------------------------------------------------------------
const cropCache = new Map<string, Promise<string>>()      // insertion order = age; the oldest go first
const CROPS_KEPT = 300
function renderCrop(path: string, page: number, r: Region, px: number): Promise<string> {
  return (async () => {
    const p = await (await getDoc(path)).getPage(page)
    const v1 = p.getViewport({ scale: 1 })
    const s = Math.min(5, Math.max(0.5, px / (r.w * v1.width)))
    const vp = p.getViewport({ scale: s, offsetX: -r.x * v1.width * s, offsetY: -r.y * v1.height * s })
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.ceil(r.w * v1.width * s)); c.height = Math.max(1, Math.ceil(r.h * v1.height * s))
    await p.render({ canvas: c, viewport: vp }).promise
    const blob = await new Promise<Blob | null>(ok => c.toBlob(ok, 'image/png'))
    if (!blob) throw new Error('could not draw')
    return URL.createObjectURL(blob)
  })()
}

/** A region of a page as an image `px` wide (an object URL), drawn in its turn in the queue. */
export function useCrop(path: string, page: number, r: Region, px: number): string | null | 'error' {
  const key = `${path}#${page}:${r.x},${r.y},${r.w},${r.h}@${px}`
  const [src, setSrc] = useState<string | null | 'error'>(null)
  useEffect(() => {
    let live = true
    const done = (pr: Promise<string>) => pr.then(u => live && setSrc(u), () => live && setSrc('error'))
    const have = cropCache.get(key)
    if (have) { done(have); return () => { live = false } }
    const job: Job = {
      key: `C${key}`, pri: priOf.get(`${path}#${page}`) ?? -1,
      run: async () => {
        const pr = renderCrop(path, page, r, px)
        cropCache.set(key, pr)
        pr.catch(() => cropCache.delete(key))
        while (cropCache.size > CROPS_KEPT) {
          const [k, old] = cropCache.entries().next().value!
          cropCache.delete(k); old.then(u => URL.revokeObjectURL(u), () => {})
        }
        done(pr)
        await pr.catch(() => {})
      },
    }
    crops.push(job)
    pump()
    return () => { live = false; const i = crops.indexOf(job); if (i >= 0) crops.splice(i, 1) }   // scrolled away first: not drawn
  }, [key])  // eslint-disable-line react-hooks/exhaustive-deps
  return src
}
