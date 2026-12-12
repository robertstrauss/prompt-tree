// The connections screen (SPEC §2.2), inside the settings pane: each agent, local model server and API
// with its status, a test (a free round trip), and the commands that set up the rest (click to copy).
import { useEffect, useState } from 'react'

interface Conn { id: string; kind: 'agent' | 'local' | 'api' | 'embed'; name: string; status: 'ready' | 'off' | 'missing' | 'partial'; detail: string; setup: { label: string; cmd: string; action?: string }[]; testable: boolean }
type Result = { ok: boolean; detail: string; ms: number } | 'running'

const KIND: Record<Conn['kind'], string> = { agent: 'Agents', local: 'Local models', api: 'APIs', embed: 'Search' }

export function Connections() {
  const [list, setList] = useState<Conn[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [tests, setTests] = useState<Record<string, Result>>({})
  const [copied, setCopied] = useState<string | null>(null)
  const load = () => fetch('/api/connections').then(r => r.json()).then(j => { if (j.error) throw new Error(j.error); setList(j.connections) }).catch(e => setErr(String(e.message ?? e)))
  useEffect(() => { load() }, [])
  const test = async (id: string) => {
    setTests(t => ({ ...t, [id]: 'running' }))
    const r = await fetch('/api/connections/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) })
      .then(r => r.json()).catch(e => ({ ok: false, detail: String(e.message ?? e), ms: 0 }))
    setTests(t => ({ ...t, [id]: r }))
  }
  const [acting, setActing] = useState<Record<string, string>>({})
  const act = async (action: string) => {                // a step the server does (import an agent's sessions)
    const [what, id] = action.split(':')
    if (what !== 'import') return
    setActing(a => ({ ...a, [action]: 'importing…' }))
    const r = await fetch('/api/connections/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) })
      .then(r => r.json()).catch(e => ({ error: String(e.message ?? e) }))
    setActing(a => ({ ...a, [action]: r.error ? r.error : `${r.imported} ${r.imported === 1 ? 'session' : 'sessions'} read in` }))
    load()
  }
  const copy = (s: string) => navigator.clipboard.writeText(s.replace(/\s+#.*$/, '')).then(() => { setCopied(s); setTimeout(() => setCopied(c => (c === s ? null : c)), 1200) })
  if (err) return <div className="conn-err">{err}</div>
  if (!list) return <div className="shint">checking…</div>
  const kinds = [...new Set(list.map(c => c.kind))]
  return (
    <div className="conns">
      {kinds.map(k => <div key={k}>
        <div className="conn-kind">{KIND[k]}</div>
        {list.filter(c => c.kind === k).map(c => {
          const t = tests[c.id]
          return (
            <div key={c.id} className={`conn ${c.status}`}>
              <div className="conn-row">
                <span className="conn-dot" title={c.status} />
                <span className="conn-name">{c.name}</span>
                {c.testable && <button className="conn-test" disabled={t === 'running'} onClick={() => test(c.id)}>{t === 'running' ? '…' : 'Test'}</button>}
              </div>
              <div className="conn-detail">{c.detail}</div>
              {t && t !== 'running' && <div className={`conn-result ${t.ok ? 'ok' : 'bad'}`}>{t.ok ? '✓' : '✕'} {t.detail}{t.ms ? ` · ${t.ms} ms` : ''}</div>}
              {c.setup.map(s => <div key={s.cmd} className="conn-step">{s.label}: {s.action
                ? <><button className="conn-act" disabled={acting[s.action] === 'importing…'} onClick={() => act(s.action!)}>{s.cmd}</button>{acting[s.action] && <span className="conn-acted">{acting[s.action]}</span>}</>
                : <code className="conn-cmd" title="Copy" onClick={() => copy(s.cmd)}>{copied === s.cmd ? 'copied' : s.cmd}</code>}</div>)}
            </div>
          )
        })}
      </div>)}
      <button className="conn-refresh" onClick={() => { setList(null); setTests({}); load() }}>Check again</button>
    </div>
  )
}
