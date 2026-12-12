import type { ReactElement } from 'react'
// A chat's icon: which agent it is (its own mark, drawn simply here), or a shell or an editor when it
// has no agent in it. Any other chat (an API or a local model) gets a plain speech bubble.

const S = { width: 13, height: 13, viewBox: '0 0 16 16', 'aria-hidden': true } as const

/** Claude: the starburst. */
const CLAUDE = <svg {...S}><g stroke="#D97757" strokeWidth="1.9" strokeLinecap="round">
  {[0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5].map(a => <line key={a} x1="8" y1="2" x2="8" y2="14" transform={`rotate(${a} 8 8)`} />)}
</g></svg>

/** Codex: a terminal prompt in a dark rounded square. */
const CODEX = <svg {...S}><rect x="1" y="1.5" width="14" height="13" rx="3.5" fill="currentColor" className="ai-codex-bg" />
  <path d="M4.5 6l2.2 2-2.2 2M8.3 10.5h3.2" fill="none" stroke="var(--bg, #fff)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>

/** Gemini: the four-pointed spark. */
const GEMINI = <svg {...S}><defs><linearGradient id="ai-gem" x1="0" y1="1" x2="1" y2="0">
  <stop offset="0" stopColor="#4285F4" /><stop offset=".55" stopColor="#9B72CB" /><stop offset="1" stopColor="#D96570" /></linearGradient></defs>
  <path d="M8 .8C8.5 4.6 11.4 7.5 15.2 8 11.4 8.5 8.5 11.4 8 15.2 7.5 11.4 4.6 8.5.8 8 4.6 7.5 7.5 4.6 8 .8z" fill="url(#ai-gem)" /></svg>

/** A shell: a window with a dollar prompt. */
const SHELL = <svg {...S}><rect x="1.2" y="2" width="13.6" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" />
  <path d="M1.5 5h13" stroke="currentColor" strokeWidth="1.1" /><text x="4" y="12.2" fontSize="6.5" fontFamily="ui-monospace, monospace" fill="currentColor">$_</text></svg>

/** An editor: a page and a pen. */
const EDITOR = <svg {...S}><path d="M3 1.5h6.5L13 5v9.5H3z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  <path d="M5.5 8h5M5.5 10.5h3.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></svg>

/** Another model (an API or a local one): a speech bubble. */
const OTHER = <svg {...S}><path d="M2 3.5A1.5 1.5 0 013.5 2h9A1.5 1.5 0 0114 3.5v6a1.5 1.5 0 01-1.5 1.5H7l-3 3v-3h-.5A1.5 1.5 0 012 9.5z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>

export type AgentKind = 'claude' | 'codex' | 'gemini' | 'shell' | 'editor' | 'other'

/** Which icon a chat gets: its mode first (no agent in it), then its adapter. */
export function agentKind(t: { adapter?: string; mode?: string; by?: string }): AgentKind {
  if (t.mode === 'shell') return 'shell'
  if (t.mode === 'editor') return 'editor'
  if (t.by === 'claude' || t.by === 'codex' || t.by === 'gemini') return t.by
  if (t.adapter === 'claude-code') return 'claude'
  if (t.adapter === 'codex') return 'codex'
  if (t.adapter === 'gemini') return 'gemini'
  return 'other'
}

const ICONS: Record<AgentKind, ReactElement> = { claude: CLAUDE, codex: CODEX, gemini: GEMINI, shell: SHELL, editor: EDITOR, other: OTHER }
const NAMES: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', shell: 'Shell', editor: 'Notes', other: 'Chat' }

export function AgentIcon({ t }: { t: { adapter?: string; mode?: string; by?: string } }) {
  const k = agentKind(t)
  return <span className={`lic ai ai-${k}`} title={NAMES[k]}>{ICONS[k]}</span>
}
