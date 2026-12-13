// Markdown with math. `$…$` is math only when it looks like math (pandoc's rule, stricter), so shell
// variables (`$HOME`, `$P and $Q`) and prices stay text; KaTeX errors render as plain text, not red.
// Equations, tables and code blocks keep their source: a `</>` toggle and copy menu on hover (§2.4).
import { createContext, memo, useContext, useMemo, useRef, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { guardDollars } from './dollars.ts'
import { splitTags } from './xtags.ts'
import { blocks } from './mdblocks.ts'
import { MATH_FORMATS, Src, TABLE_FORMATS, texOf } from './Source.tsx'
import { FENCE_LANGS, Fence } from './Fence.tsx'

const KATEX = { throwOnError: false, errorColor: 'inherit', strict: false }
const InMath = createContext(false)            // inside an equation already wrapped: its inner spans aren't

const classes = (n: any): string[] => { const c = n?.properties?.className; return Array.isArray(c) ? c : typeof c === 'string' ? c.split(' ') : [] }
const textOf = (n: any): string => (n?.type === 'text' ? n.value : (n?.children ?? []).map(textOf).join(''))

function MathSpan({ node, children, ...props }: any) {
  const inside = useContext(InMath)
  const cs = classes(node)
  const display = cs.includes('katex-display'), inline = cs.includes('katex')
  const span = <span {...props}>{children}</span>
  if (inside || !(display || inline)) return span
  return (
    <InMath.Provider value>
      <Src kind={display ? 'math' : 'inline-math'} inline={!display} source={texOf(node)} formats={MATH_FORMATS}>{span}</Src>
    </InMath.Provider>
  )
}

/** Structured input in a message (`<skill_info>…</skill_info>`): a closed box with the tag's name,
 *  opened to show what it holds, as written. */
export function XTag({ name, attrs, body }: { name: string; attrs: string; body: string }) {
  return <details className="xtag"><summary><span className="xtag-name">{name}</span>{attrs && <span className="xtag-attrs"> {attrs}</span>}</summary>
    <div className="xtag-body">{body || <i>(empty)</i>}</div></details>
}

/** Text with its outermost tags as boxes; the rest drawn by `render`. */
export function Tagged({ text, render }: { text: string; render: (s: string, k: number) => ReactNode }) {
  const segs = useMemo(() => splitTags(text), [text])
  if (segs.length === 1 && segs[0].t === 'text') return <>{render(segs[0].s, 0)}</>
  return <>{segs.map((x, k) => (x.t === 'tag' ? <XTag key={k} name={x.name} attrs={x.attrs} body={x.body} /> : render(x.s, k)))}</>
}

/** `agent`: an agent's text, whose LaTeX written without delimiters is found too (dollars.ts). */
export function Md({ text, plain, agent, streaming }: { text: string; plain?: boolean; agent?: boolean; streaming?: boolean }) {
  const md = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  if (plain) return <MdOne text={md} plain />
  if (streaming) return <div className="md-stream">{blocks(md).map((b, k) => <MdOne key={k} text={b} agent={agent} />)}</div>
  return <Tagged text={md} render={(s, k) => <MdOne key={k} text={s.trim()} agent={agent} />} />
}

const MdOne = memo(function MdOne({ text: md, plain, agent }: { text: string; plain?: boolean; agent?: boolean }) {
  const src = useMemo(() => guardDollars(md, { agent }), [md, agent])
  const srcRef = useRef(src)
  srcRef.current = src
  // (the same components from one render to the next: new ones would be new element types, and
  // everything drawn would be thrown away and made again each time the text grows)
  const components = useMemo<Components | undefined>(() => (plain ? undefined : {
    span: MathSpan,
    table: ({ node, ...props }) => {
      const p = node?.position
      const source = p?.start.offset !== undefined && p.end.offset !== undefined ? srcRef.current.slice(p.start.offset, p.end.offset) : textOf(node)
      return <Src kind="table" source={source} formats={TABLE_FORMATS}><table {...props} /></Src>
    },
    pre: ({ node, ...props }) => {
      const code = (node?.children ?? []).find((c: any) => c.tagName === 'code') as any
      const lang = classes(code).find(c => c.startsWith('language-'))?.slice(9)
      const source = textOf(code ?? node).replace(/\n$/, '')
      if (lang && FENCE_LANGS.has(lang))            // drawn: a diagram, a chart, a widget (§2.5)
        return <Src kind={lang === 'mermaid' ? 'diagram' : lang === 'html-widget' ? 'widget' : 'chart'} lang={lang} source={source}><Fence lang={lang} src={source} /></Src>
      return <Src kind="code" lang={lang} source={textOf(code ?? node).replace(/\n$/, '')}><pre {...props} /></Src>
    },
  }), [plain])
  if (!md) return null
  return <div className="md"><Markdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[[rehypeKatex, KATEX]]} components={components}>{src}</Markdown></div>
})
