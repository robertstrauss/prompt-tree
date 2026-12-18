// Two small circles beside the prompt field's agent and model: how full this chat's context is, and
// how much of the agent's plan limit is used (Codex reports it) or, where no limit is reported, the
// tokens this chat has used. Hover for the numbers. They follow the chat as it is written.
import { useEffect, useState } from 'react'
import { onStoreChange } from './api.ts'

interface Usage {
  context?: { used: number; window?: number }
  tokens?: { input: number; output: number; cached?: number }
  limits?: { label: string; used: number; resets?: string }[]
  model?: string
  note?: string
}

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n))
const when = (iso: string) => {
  const d = new Date(iso), days = (d.getTime() - Date.now()) / 864e5
  return days > 1 ? d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** A ring filled to `f` (0–1; undefined: no measure, drawn faint). Turns amber past 70%, red past 90%. */
function Ring({ f, title, label }: { f?: number; title: string; label: string }) {
  const r = 6.5, c = 2 * Math.PI * r, v = f === undefined ? 0 : Math.max(0, Math.min(1, f))
  const tone = f === undefined ? 'none' : v >= 0.9 ? 'hot' : v >= 0.7 ? 'warm' : 'ok'
  return (
    <span className={`uring ${tone}`} title={title} aria-label={title}>
      <svg width="16" height="16" viewBox="0 0 16 16">
        <circle cx="8" cy="8" r={r} className="track" />
        {f !== undefined && <circle cx="8" cy="8" r={r} className="fill" strokeDasharray={`${c * v} ${c}`} transform="rotate(-90 8 8)" />}
      </svg>
      <span className="ulabel">{label}</span>
    </span>
  )
}

export function UsageRings({ tree, node, contextWindow }: { tree?: string; node?: string; contextWindow?: number }) {
  const [u, setU] = useState<Usage | null>(null)
  useEffect(() => {
    if (!tree) { setU(null); return }
    let live = true, t = 0
    const load = () => fetch(`/api/usage?tree=${encodeURIComponent(tree)}${node ? `&node=${encodeURIComponent(node)}` : ''}`).then(r => r.json()).then(x => { if (live) setU(x) }).catch(() => {})
    load()
    const off = onStoreChange(ids => { if (ids.includes(tree) || ids.includes('*')) { clearTimeout(t); t = window.setTimeout(load, 300) } })
    return () => { live = false; off(); clearTimeout(t) }
  }, [tree, node])
  if (!u || (!u.context && !u.tokens && !u.limits)) return null
  const win = u.context?.window ?? contextWindow
  const cf = u.context && win ? u.context.used / win : undefined
  const ctxTitle = u.context
    ? `Context: ${k(u.context.used)}${win ? ` of ${k(win)} tokens (${Math.round((cf ?? 0) * 100)}%)` : ' tokens'}${u.model ? ` · ${u.model}` : ''}`
    : 'Context: not reported'
  const tok = u.tokens
  const tokLine = tok ? `This chat: ${k(tok.input + (tok.cached ?? 0))} in${tok.cached ? ` (${k(tok.cached)} cached)` : ''}, ${k(tok.output)} out` : ''
  const top = u.limits?.reduce((a, b) => (b.used > a.used ? b : a))
  const useTitle = [
    ...(u.limits ?? []).map(l => `${l.label}: ${Math.round(l.used)}% used${l.resets ? `, resets ${when(l.resets)}` : ''}`),
    tokLine,
    ...(!u.limits && u.note ? [`(${u.note})`] : []),
  ].filter(Boolean).join('\n')
  return (
    <span className="urings">
      <Ring f={cf} title={ctxTitle} label={cf !== undefined ? `${Math.round(cf * 100)}%` : u.context ? k(u.context.used) : '–'} />
      <Ring f={top ? top.used / 100 : undefined} title={useTitle || 'Usage: not reported'} label={top ? `${Math.round(top.used)}%` : tok ? k(tok.input + (tok.cached ?? 0) + tok.output) : '–'} />
    </span>
  )
}
