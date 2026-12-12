// A widget's or an artifact's page in a chat: a sandboxed frame sized to what it holds (it reports its
// height), up to a screen. Longer (a document, an app): a card that opens it full size over the app, or
// on claude.ai when it was published there. The same viewer opens one picked in the file list.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const CAP = 640, LONG = 1100

/** A page's HTML, for a srcdoc frame (a frame loading a URL is blocked by some browsers' embedding rules). */
function usePage(src: string | null): string | undefined {
  const [html, setHtml] = useState<string>()
  useEffect(() => {
    if (!src) return
    let live = true
    fetch(src).then(r => (r.ok ? r.text() : Promise.reject(new Error(String(r.status))))).then(t => { if (live) setHtml(t) },
      () => { if (live) setHtml('<p style="font:13px system-ui;color:#888">This page could not be read.</p>') })
    return () => { live = false }
  }, [src])
  return html
}

export const pageUrl = (tree: string, node: string, i: number) => `/api/widget/${encodeURIComponent(tree)}/${node}/${i}`

let openFn: ((p: Viewing) => void) | null = null
export interface Viewing { src: string; title: string; url?: string }
/** Open a page full size (from anywhere). */
export const viewPage = (p: Viewing) => openFn?.(p)

/** The full-size viewer: mounted once by the app. Escape or × closes it. */
export function PageViewer() {
  const [v, setV] = useState<Viewing | null>(null)
  useEffect(() => { openFn = setV; return () => { openFn = null } }, [])
  const html = usePage(v?.src ?? null)
  useEffect(() => {
    if (!v) return
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setV(null) } }
    addEventListener('keydown', k, true)
    return () => removeEventListener('keydown', k, true)
  }, [v])
  if (!v) return null
  return createPortal(
    <div className="pageview-back" onPointerDown={e => { if (e.target === e.currentTarget) setV(null) }}>
      <div className="pageview">
        <div className="pvhead"><b>{v.title.replace(/_/g, ' ')}</b>
          {v.url && <a href={v.url} target="_blank" rel="noreferrer noopener">open on claude.ai ↗</a>}
          <a href={v.src} target="_blank" rel="noreferrer noopener">new tab ↗</a>
          <button onClick={() => setV(null)} title="Close (Esc)">×</button></div>
        <iframe sandbox="allow-scripts" srcDoc={html ?? ''} title={v.title} />
      </div>
    </div>, document.body)
}

export function PageFrame({ tree, node, i, title, artifact, url }: { tree: string; node: string; i: number; title: string; artifact?: boolean; url?: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [h, setH] = useState<number | null>(null)
  const src = pageUrl(tree, node, i)
  const html = usePage(src)
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || typeof e.data?.ptWidgetH !== 'number') return
      setH(Math.ceil(e.data.ptWidgetH))
    }
    addEventListener('message', on)
    return () => removeEventListener('message', on)
  }, [])
  // (an artifact's claude.ai link is in its tool's result: asked for when it opens)
  const open = async () => {
    let link = url
    if (!link && artifact) try {
      const r = await (await fetch(`/api/visuals?tree=${encodeURIComponent(tree)}`)).json() as { pages: { node: string; i: number; url?: string }[] }
      link = r.pages.find(x => x.node === node && x.i === i)?.url
    } catch { /* none */ }
    viewPage({ src, title, url: link })
  }
  const long = h !== null && h > LONG
  return (
    <div className={`pageframe${long ? ' long' : ''}`}>
      <div className="pfhead"><span className="pfkind">{artifact ? 'artifact' : 'widget'}</span><span className="pftitle">{title.replace(/_/g, ' ')}</span>
        {long && <span className="pfsize">{Math.round(h! / 700)} screens long</span>}
        <button onClick={open} title="Open it full size">open ⤢</button></div>
      {/* a long page: kept loaded (it keeps telling its height) but shown only as its top, faded */}
      <iframe ref={frame} sandbox="allow-scripts" title={title} srcDoc={html ?? ''}
        style={{ height: long ? 160 : Math.max(80, Math.min(CAP, h ?? 320)) }} />
      {long && <button className="pfmore" onClick={open}>Open the whole page ⤢</button>}
    </div>
  )
}

export interface PageItem { tree: string; node: string; i: number; kind: string; title: string; ts: string; url?: string; file?: string }

/** A chat's widgets and artifacts, under its row in the file list (read when it is opened). Click: the viewer. */
export function ChatPages({ tree }: { tree: string }) {
  const [pages, setPages] = useState<PageItem[] | null>(null)
  useEffect(() => {
    let live = true
    fetch(`/api/visuals?tree=${encodeURIComponent(tree)}`).then(r => r.json()).then((r: { pages: PageItem[] }) => { if (live) setPages(r.pages) }, () => { if (live) setPages([]) })
    return () => { live = false }
  }, [tree])
  if (!pages) return <div className="lpages"><div className="lnone">…</div></div>
  return (
    <div className="lpages">
      {pages.map(p => (
        <button key={`${p.node}/${p.i}`} className="lrow file lpage" title={`${p.kind === 'artifact' ? 'Artifact' : 'Widget'}${p.file ? ` · ${p.file}` : ''} · click: open`}
          onClick={() => viewPage({ src: pageUrl(p.tree, p.node, p.i), title: p.title, url: p.url })}>
          <span className="lic">{p.kind === 'artifact' ? '▣' : '◳'}</span><span className="lt">{p.title.replace(/_/g, ' ')}</span>
        </button>
      ))}
      {!pages.length && <div className="lnone">none</div>}
    </div>
  )
}

/** A page in a frame of a given size (canvas cards). */
export function PageDoc({ src, title, className }: { src: string; title: string; className?: string }) {
  const html = usePage(src)
  return <iframe className={className} sandbox="allow-scripts" title={title} srcDoc={html ?? ''} />
}
