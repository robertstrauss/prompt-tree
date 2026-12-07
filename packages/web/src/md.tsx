// Markdown with math. `$…$` is math only when it looks like math (pandoc's rule, stricter), so shell
// variables (`$HOME`, `$P and $Q`) and prices stay text; KaTeX errors render as plain text, not red.
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { guardDollars } from './dollars.ts'

const KATEX = { throwOnError: false, errorColor: 'inherit', strict: false }

export function Md({ text }: { text: string }) {
  const md = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  if (!md) return null
  return <div className="md"><Markdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[[rehypeKatex, KATEX]]}>{guardDollars(md)}</Markdown></div>
}

