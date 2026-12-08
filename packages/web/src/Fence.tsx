// Fenced blocks that draw themselves, with no tool call (SPEC §2.5), so models with weak tool use still
// get visuals: ```mermaid (a diagram), ```vega-lite / ```vega (a chart), ```html-widget (a sandboxed
// page with no network). The libraries load only when such a block first shows. A block that fails to
// draw shows its source and the error; the `</>` toggle (§2.4) always has the source.
import { useEffect, useRef, useState } from 'react'

export const FENCE_LANGS = new Set(['mermaid', 'vega-lite', 'vega', 'html-widget'])

let seq = 0
const dark = () => document.documentElement.classList.contains('dark')

function Failed({ src, err }: { src: string; err: string }) {
  return <div className="fence-err"><div className="fence-msg">could not draw this: {err}</div><pre><code>{src}</code></pre></div>
}

export function Diagram({ src }: { src: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const mermaid = (await import('mermaid')).default
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark() ? 'dark' : 'neutral', fontFamily: 'inherit' })
        const { svg } = await mermaid.render(`pt-mermaid-${++seq}`, src)
        if (live && box.current) { box.current.innerHTML = svg; setErr(null) }   // strict: mermaid sanitises its own output
      } catch (e) { if (live) setErr(String((e as Error).message ?? e).split('\n')[0]) }
    })()
    return () => { live = false }
  }, [src])
  return err ? <Failed src={src} err={err} /> : <div ref={box} className="fence diagram" />
}

export function Chart({ src, lang, fill }: { src: string; lang: 'vega-lite' | 'vega'; fill?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    let live = true, done: (() => void) | undefined
    ;(async () => {
      try {
        let spec = JSON.parse(src)
        // in a preview box: the chart fills the box (Vega-Lite sizes to its container)
        if (fill && lang === 'vega-lite') spec = { ...spec, width: 'container', height: 'container', autosize: { type: 'fit', contains: 'padding' } }
        const embed = (await import('vega-embed')).default
        if (!live || !box.current) return
        const r = await embed(box.current, spec, { mode: lang, actions: false, renderer: 'svg', theme: dark() ? 'dark' : undefined })
        done = () => r.finalize()
        setErr(null)
      } catch (e) { if (live) setErr(String((e as Error).message ?? e).split('\n')[0]) }
    })()
    return () => { live = false; done?.() }
  }, [src, lang, fill])
  return err ? <Failed src={src} err={err} /> : <div ref={box} className="fence chart" />
}

/** No network: a content security policy allowing only what is inline (and data: images). */
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:"
export function HtmlWidget({ src, fill }: { src: string; fill?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [h, setH] = useState(120)
  useEffect(() => {                                // the page reports its height; the frame follows (60–800 px)
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || typeof e.data?.ptWidgetH !== 'number') return
      setH(Math.max(60, Math.min(800, Math.ceil(e.data.ptWidgetH))))
    }
    addEventListener('message', on)
    return () => removeEventListener('message', on)
  }, [])
  const page = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">
<style>body { margin: 12px; font: 14px/1.45 -apple-system, system-ui, sans-serif; color: #1d1d1f; background: transparent; }</style>${src}
<script>addEventListener('error', e => { const t = e.target; if (t instanceof HTMLImageElement) t.style.display = 'none' }, true)   // a blocked network image: no broken icon
new ResizeObserver(() => parent.postMessage({ ptWidgetH: document.body.getBoundingClientRect().bottom + 12 }, '*')).observe(document.body)</script>`
  return <iframe ref={frame} className="fence widget" style={{ height: fill ? '100%' : h }} sandbox="allow-scripts" srcDoc={page} title="widget" />
}

export function Fence({ lang, src, fill }: { lang: string; src: string; fill?: boolean }) {
  if (lang === 'mermaid') return <Diagram src={src} />
  if (lang === 'vega-lite' || lang === 'vega') return <Chart src={src} lang={lang} fill={fill} />
  return <HtmlWidget src={src} fill={fill} />
}
