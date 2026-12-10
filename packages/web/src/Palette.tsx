// The command palette (⌘K; ⌘P opens it for files and chats only): one field that finds any chat,
// document or folder by name and runs any of the app's actions. ↑↓ choose, Enter opens, Esc closes.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { rank } from './fuzzy.ts'
import type { TreeMeta } from './api.ts'

export interface Command { id: string; label: string; hint?: string; run: () => void }
type Entry =
  | { k: 'tree'; t: TreeMeta; text: string; sub: string }
  | { k: 'dir'; dir: string; text: string; sub: string }
  | { k: 'cmd'; c: Command; text: string; sub: string }

const KIND: Record<string, string> = { pdf: 'PDF', md: 'Markdown', code: 'Code' }
const short = (p: string, home: string) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p)

export function Palette({ trees, last, home, commands, only, onTree, onDir, onClose }: {
  trees: TreeMeta[]; last: Map<string, string>; home: string; commands: Command[]
  only?: 'items'                                  // ⌘P: no commands
  onTree: (id: string) => void; onDir: (dir: string) => void; onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const list = useRef<HTMLDivElement>(null)

  const entries = useMemo<Entry[]>(() => {
    const out: Entry[] = []
    const dirs = new Set<string>()
    for (const t of trees) {
      if (t.archived || t.check) continue
      const name = t.title || (t.doc ? (t.cwd ?? t.id).split('/').pop()! : 'Untitled chat')
      out.push({ k: 'tree', t, text: name, sub: [t.doc ? KIND[t.docKind ?? 'pdf'] : 'Chat', t.cwd ? short(t.cwd, home) : ''].filter(Boolean).join(' · ') })
      if (t.cwd) dirs.add(t.cwd)
    }
    for (const d of dirs) out.push({ k: 'dir', dir: d, text: short(d, home), sub: 'Folder' })
    if (only !== 'items') for (const c of commands) out.push({ k: 'cmd', c, text: c.label, sub: c.hint ?? '' })
    return out
  }, [trees, home, commands, only])

  const shown = useMemo(() => {
    if (!q.trim()) {                                 // nothing typed: the commands, then recent chats
      const ts = (e: Entry) => (e.k === 'tree' ? last.get(e.t.id) ?? '' : '')
      const recent = entries.filter(e => e.k === 'tree').sort((a, b) => ts(b).localeCompare(ts(a))).slice(0, 12)
      return [...entries.filter(e => e.k === 'cmd'), ...recent].map(item => ({ item, at: [] as number[] }))
    }
    // a command whose name matches outranks a chat that merely mentions it
    return rank(q, entries, e => e.text, 60).map((r, i) => ({ ...r, i })).sort((a, b) => (a.item.k === 'cmd' ? -0.5 : 0) + a.i - ((b.item.k === 'cmd' ? -0.5 : 0) + b.i))
  }, [q, entries, last])

  useEffect(() => setSel(0), [q])
  useEffect(() => { list.current?.querySelector('.pal-row.on')?.scrollIntoView({ block: 'nearest' }) }, [sel])

  const choose = (e: Entry | undefined) => {
    if (!e) return
    onClose()
    if (e.k === 'tree') onTree(e.t.id)
    else if (e.k === 'dir') onDir(e.dir)
    else e.c.run()
  }

  return (
    <div className="pal-back" onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="pal" role="dialog" aria-label="Command palette">
        <input autoFocus value={q} onChange={e => setQ(e.target.value)} spellCheck={false}
          placeholder={only === 'items' ? 'Open a chat, document or folder…' : 'Open a chat, document or folder, or run a command…'}
          onKeyDown={e => {
            e.stopPropagation()
            if (e.key === 'Escape') { e.preventDefault(); onClose() }
            else if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => Math.min(s + 1, shown.length - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(s => Math.max(s - 1, 0)) }
            else if (e.key === 'Enter') { e.preventDefault(); choose(shown[sel]?.item) }
          }} />
        <div className="pal-list" ref={list}>
          {shown.map(({ item, at }, i) => (
            <div key={i} className={`pal-row ${item.k}${i === sel ? ' on' : ''}`} onPointerMove={() => setSel(i)} onClick={() => choose(item)}>
              <span className="pal-icon">{item.k === 'cmd' ? '›' : item.k === 'dir' ? '▸' : item.t.doc ? '▤' : '◦'}</span>
              <span className="pal-text">{mark(item.text, at)}</span>
              <span className="pal-sub">{item.sub}</span>
            </div>
          ))}
          {!shown.length && <div className="pal-empty">Nothing matches.</div>}
        </div>
      </div>
    </div>
  )
}

function mark(s: string, at: number[]): ReactNode {
  if (!at.length) return s
  const set = new Set(at), out: ReactNode[] = []
  let buf = '', hit = false
  const flush = () => { if (buf) out.push(hit ? <b key={out.length}>{buf}</b> : buf); buf = '' }
  for (let i = 0; i < s.length; i++) {
    const h = set.has(i)
    if (h !== hit) { flush(); hit = h }
    buf += s[i]
  }
  flush()
  return out
}
