// Rendered elements keep their source (SPEC §2.4): equations, tables, code, widgets and images get a
// small toolbar at their top-right on hover: `</>` swaps the rendering for its source in place, and
// copy copies the source, with a menu of other formats where they make sense (a table as CSV or TSV,
// an equation as MathML, an image as the picture). Over a hovered element, ⌘⌥U toggles and ⌘⇧C copies.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

export interface Format { label: string; get: (el: HTMLElement) => string | Promise<Blob> }
export type Kind = 'math' | 'inline-math' | 'table' | 'code' | 'widget' | 'image' | 'message' | 'diagram' | 'chart'

const LABEL: Record<Kind, string> = { math: 'LaTeX', 'inline-math': 'LaTeX', table: 'Markdown', code: 'code', widget: 'HTML', image: 'image', message: 'Markdown', diagram: 'Mermaid', chart: 'Vega-Lite' }

/** Where an element's source lives (a message's block), so it can be edited into a new branch. */
export interface EditTarget { tree: string; node: string; block: number }
/** `rewrite`: what the user wrote (a note, a command) is changed in place; else saving makes a new branch. */
export interface EditOpen extends EditTarget { kind: Kind; lang?: string; source: string; rewrite?: boolean }
export const EditCtx = createContext<{ at: EditTarget; open: (e: EditOpen) => void } | null>(null)

/** Puts a command an agent wrote into this chat's prompt, as a shell command to check and run (↵). */
export const RunCtx = createContext<((src: string) => void) | null>(null)
const SHELLS = /^(sh|bash|zsh|shell|console|shell-?session|terminal)$/i
/** The command of a shell block: without the prompts and output of a pasted session. */
export const commandOf = (src: string) => {
  const ls = src.split('\n'), typed = ls.filter(l => /^\s*[$%] /.test(l))
  return (typed.length ? typed.map(l => l.replace(/^\s*[$%] /, '')) : ls).join('\n').trim()
}

/** The element the pointer is over (for the keyboard shortcuts). */
let hovered: { toggle: () => void; copy: () => void } | null = null
if (typeof window !== 'undefined') {
  addEventListener('keydown', e => {
    if (!hovered || !e.metaKey) return
    if (e.altKey && e.code === 'KeyU') { e.preventDefault(); hovered.toggle() }
    else if (e.shiftKey && e.code === 'KeyC' && !getSelection()?.toString()) { e.preventDefault(); hovered.copy() }
  })
}

async function put(v: string | Promise<Blob>) {
  if (typeof v === 'string') return navigator.clipboard.writeText(v)
  const b = await v
  return navigator.clipboard.write([new ClipboardItem({ [b.type]: b })])
}

const COPY = <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="5" y="5" width="8.5" height="8.5" rx="1.5" /><path d="M10.5 5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5H5" /></svg>

export function Src({ kind, source, lang, formats = [], children, inline }: {
  kind: Kind; source: string; lang?: string; formats?: Format[]; children: ReactNode; inline?: boolean
}) {
  const [raw, setRaw] = useState(false)
  const [menu, setMenu] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const edit = useContext(EditCtx), run = useContext(RunCtx)
  const el = useRef<HTMLElement>(null)
  const all: Format[] = source ? [{ label: LABEL[kind], get: () => source }, ...formats] : formats
  const copy = (f: Format) => {
    put(f.get(el.current!)).then(() => { setDone(f.label); setTimeout(() => setDone(null), 1100) }, () => setDone('copy failed'))
    setMenu(false)
  }
  const me = useRef({ toggle: () => setRaw(r => !r), copy: () => copy(all[0]) })
  me.current.copy = () => copy(all[0])
  useEffect(() => () => { if (hovered === me.current) hovered = null }, [])
  useEffect(() => {
    if (!menu) return
    const close = (e: PointerEvent) => { if (!el.current?.contains(e.target as Node)) setMenu(false) }
    addEventListener('pointerdown', close, true)
    return () => removeEventListener('pointerdown', close, true)
  }, [menu])
  const Tag = (inline ? 'span' : 'div') as 'div'
  return (
    <Tag ref={el as React.RefObject<HTMLDivElement>} className={`src-el ${kind}${raw ? ' raw' : ''}${menu ? ' menu-open' : ''}`}
      onMouseEnter={() => { hovered = me.current }} onMouseLeave={() => { if (hovered === me.current) hovered = null }}>
      {raw
        ? (inline ? <code className="src-inline">{source}</code> : <pre className="src-view" data-lang={lang ?? LABEL[kind]}><code>{source}</code></pre>)
        : children}
      <span className="src-bar" onClick={e => e.stopPropagation()}>
        {run && kind === 'code' && SHELLS.test(lang ?? '') && source.trim() && <button className="run" title="Put it in the prompt as a shell command, to check and run (↵)" onClick={() => run(commandOf(source))}>▶ Run</button>}
        {kind !== 'image' && <button className={raw ? 'on' : ''} title={`${raw ? 'Show it rendered' : 'Show the source'} (⌘⌥U)`} onClick={() => setRaw(r => !r)}>{'</>'}</button>}
        <button title={`Copy ${all[0].label} (⌘⇧C)`} onClick={() => copy(all[0])}>{done ? '✓' : COPY}</button>
        {edit && kind !== 'image' && source && <button title="Edit in the editor: saving makes a new branch" onClick={() => edit.open({ ...edit.at, kind, lang, source })}>↗</button>}
        {all.length > 1 && <button className="more" title="Copy as…" onClick={() => setMenu(m => !m)}>▾</button>}
        {menu && <span className="src-menu">{all.map(f => <button key={f.label} onClick={() => copy(f)}>{f.label}</button>)}</span>}
        {done && <span className="src-done">{done === 'copy failed' ? done : `copied ${done}`}</span>}
      </span>
    </Tag>
  )
}

// ---- formats -------------------------------------------------------------------------------------

const cell = (s: string, sep: string) => (sep === ',' && /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : sep === '\t' ? s.replace(/\s+/g, ' ') : s)
const tableText = (el: HTMLElement, sep: string) =>
  [...el.querySelectorAll('tr')].map(r => [...r.querySelectorAll('th, td')].map(c => cell((c as HTMLElement).innerText.trim(), sep)).join(sep)).join('\n')
export const TABLE_FORMATS: Format[] = [
  { label: 'CSV', get: el => tableText(el, ',') },
  { label: 'TSV', get: el => tableText(el, '\t') },
]
export const MATH_FORMATS: Format[] = [{
  label: 'MathML',
  get: el => {
    const m = el.querySelector('.katex-mathml math')?.cloneNode(true) as Element | undefined
    if (!m) return ''
    m.querySelector('annotation')?.remove()
    const sem = m.querySelector('semantics')
    if (sem?.children.length === 1) sem.replaceWith(sem.children[0])
    return m.outerHTML
  },
}]
/** An image as a PNG (what the clipboard takes everywhere). */
export const imageFormat = (src: string): Format => ({
  label: 'image',
  get: () => (async () => {
    const b = await (await fetch(src)).blob()
    if (b.type === 'image/png') return b
    const img = await createImageBitmap(b)
    const c = new OffscreenCanvas(img.width, img.height)
    c.getContext('2d')!.drawImage(img, 0, 0)
    return c.convertToBlob({ type: 'image/png' })
  })(),
})

/** The TeX a KaTeX rendering was made from (its MathML annotation), from a hast node. */
export function texOf(node: unknown): string {
  let out = ''
  const walk = (n: any) => {
    if (!n || out) return
    if (n.tagName === 'annotation') { out = (n.children ?? []).map((c: any) => c.value ?? '').join(''); return }
    for (const c of n.children ?? []) walk(c)
  }
  walk(node)
  return out.trim()
}
