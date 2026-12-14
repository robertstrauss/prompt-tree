// Permissions in the page (perms.ts): an agent's question as a card (allow once, always, or deny), and in
// the prompt bar, the agent's permission mode and a gear that opens its settings file for the project. A turn starts the agent anew, so changes apply from the next.
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { answerPerm, getPermConfig, permAgentOf, permModeFor, PERM_MODES, savePermConfig, setPermModeFor, type PermConfig } from './api.ts'
import type { Ask } from './livestate.ts'

const what = (a: Ask): string => {
  const i = a.input ?? {}
  if (i.command) return String(i.command)
  const p = i.file_path ?? i.notebook_path ?? i.path ?? i.grantRoot
  if (p) return String(p)
  if (i.url) return String(i.url)
  if (Array.isArray(i.changes)) return i.changes.join('\n')
  const s = JSON.stringify(i, null, 1)
  return s.length > 400 ? s.slice(0, 400) + '…' : s
}

/** An agent's question, waiting: may it do this? */
export function AskCard({ a }: { a: Ask }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState('')
  const go = (behavior: 'allow' | 'deny', always = false) => {
    setBusy(true)
    answerPerm(a.id, behavior, always).catch(e => { setErr((e as Error).message); setBusy(false) })
  }
  const reason = a.input?.reason || a.input?.description
  return (
    <div className="perm-ask" role="alertdialog" aria-label="Permission">
      <div className="perm-head"><span className="perm-icon">⚠</span> {a.agent === 'codex' ? 'Codex' : a.agent === 'gemini' ? 'Gemini' : 'Claude'} asks to use <b>{a.tool.replace(/^mcp__[^_]+__/, '')}</b></div>
      {reason && <div className="perm-reason">{String(reason)}</div>}
      <pre className="perm-what">{what(a)}</pre>
      <div className="perm-btns">
        <button disabled={busy} className="allow" onClick={() => go('allow')}>Allow once</button>
        {(a.agent !== 'claude' || a.rule) && <button disabled={busy} onClick={() => go('allow', true)}
          title={a.agent === 'claude' ? `Adds ${a.rule} to the project's .claude/settings.local.json` : 'For the rest of this turn'}>{a.agent === 'claude' ? 'Always allow' : 'Allow for this turn'}</button>}
        <button disabled={busy} className="deny" onClick={() => go('deny')}>Deny</button>
      </div>
      {a.agent === 'claude' && a.rule && <div className="perm-rule">Always: <code>{a.rule}</code></div>}
      {err && <div className="err">{err}</div>}
    </div>
  )
}

/** The prompt bar's permission mode (for this model's agent) and the gear for its settings file. */
export function PermButtons({ model, at }: { model: string; at?: { tree: string; node: string } }) {
  const agent = permAgentOf(model)
  const [open, setOpen] = useState(false), [mode, setMode] = useState(() => (agent ? permModeFor(agent) : ''))
  useEffect(() => { if (agent) setMode(permModeFor(agent)) }, [agent])
  if (!agent) return null
  const modes = PERM_MODES[agent]
  return <span className="perm-btns-bar">
    <select className={`perm-mode${mode === 'bypassPermissions' || mode === 'full' || mode === 'yolo' ? ' risky' : ''}`} value={mode}
      title={`Permissions: ${modes.find(m => m[0] === mode)?.[2] ?? ''} (from the next message)`}
      onChange={e => { setPermModeFor(agent, e.target.value); setMode(e.target.value) }}>
      {modes.map(([v, l, d]) => <option key={v} value={v} title={d}>{l}</option>)}
    </select>
    {at && <button className="icon-btn" title="Permission settings for this project: rules, folders (from the next message)" onClick={() => setOpen(true)}>⚙</button>}
    {open && at && <PermEditor agent={agent} at={at} onClose={() => setOpen(false)} />}
  </span>
}

const HELP: Record<string, string> = {
  claude: 'permissions.allow / ask / deny: rules like "Bash(pnpm test:*)", "Edit(//abs/path/**)", "WebFetch(domain:example.com)". permissions.additionalDirectories: more folders it may use.',
  codex: 'sandbox: "read-only", "workspace-write", "danger-full-access". approvalPolicy: "untrusted", "on-request", "on-failure", "never". config: Codex config overrides (dotted keys), e.g. "sandbox_workspace_write.network_access": true.',
  gemini: 'Gemini CLI workspace settings, e.g. tools.exclude / tools.allowed, context.includeDirectories.',
}

function PermEditor({ agent, at, onClose }: { agent: 'claude' | 'codex' | 'gemini'; at: { tree: string; node: string }; onClose: () => void }) {
  const [c, setC] = useState<PermConfig | null>(null), [text, setText] = useState(''), [err, setErr] = useState(''), [saved, setSaved] = useState(false)
  useEffect(() => { getPermConfig(agent, at).then(x => { setC(x); setText(x.text) }, e => setErr((e as Error).message)) }, [agent, at.tree, at.node]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    addEventListener('keydown', k, true); return () => removeEventListener('keydown', k, true)
  }, [onClose])
  const save = async () => {
    try { const x = await savePermConfig(agent, at, text); setC(x); setText(x.text); setErr(''); setSaved(true); setTimeout(() => setSaved(false), 2500) }
    catch (e) { setErr((e as Error).message) }
  }
  let bad = ''
  try { JSON.parse(text) } catch (e) { bad = (e as Error).message }
  return (
    // (on the page itself: inside the zoomed chat column, its transform would place a fixed overlay in the column)
    createPortal(<div className="perm-modal" onClick={onClose}>
      <div className="perm-dialog" onClick={e => e.stopPropagation()} onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (!bad) save() } }}>
        <div className="perm-dialog-head">
          <b>{agent === 'claude' ? 'Claude Code' : agent === 'codex' ? 'Codex' : 'Gemini'} permissions</b>
          <span className="perm-file">{c?.file ?? '…'}{c && !c.exists ? ' (new)' : ''}</span>
          <button className="icon-btn" onClick={onClose} title="Close (Esc)">×</button>
        </div>
        <div className="perm-help">{HELP[agent]} Applies from the next message (each turn starts the agent anew).</div>
        <textarea spellCheck={false} value={text} onChange={e => setText(e.target.value)} />
        {(bad || err) && <div className="err">{bad ? `Not valid JSON: ${bad}` : err}</div>}
        <div className="perm-dialog-foot">
          <button disabled={!c} onClick={() => c && setText(c.suggested)} title="Merge the suggested rules into the text (nothing removed); then save">Merge suggestions</button>
          <span style={{ flex: 1 }} />
          {saved && <span className="perm-note">Saved</span>}
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!!bad || !c} onClick={save}>Save</button>
        </div>
      </div>
    </div>, document.body)
  )
}
