import type { ReactElement } from 'react'
// A chat's icon: which agent it is (its own mark, drawn simply here), or a shell or an editor when it
// has no agent in it. Any other chat (an API or a local model) gets a plain speech bubble.

const S = { width: 13, height: 13, viewBox: '0 0 16 16', 'aria-hidden': true } as const

/** Claude: the starburst. */
const CLAUDE = <svg {...S}><g stroke="#D97757" strokeWidth="1.9" strokeLinecap="round">
  {[0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5].map(a => <line key={a} x1="8" y1="2" x2="8" y2="14" transform={`rotate(${a} 8 8)`} />)}
</g></svg>

/** OpenAI (Codex, GPT): the knot of six interlaced links. */
const OPENAI = <svg {...S}><g fill="none" stroke="currentColor" strokeWidth="1.25" className="ai-openai-mark">
  {[0, 60, 120, 180, 240, 300].map(a => <path key={a} d="M8 8V3.6a2.6 2.6 0 0 1 4.5-1.8" transform={`rotate(${a} 8 8)`} strokeLinecap="round" />)}
  <circle cx="8" cy="8" r="2.6" /></g></svg>

/** Meta (Llama): the infinity loop. */
const META = <svg {...S}><path d="M2 10.5C2 6 4.2 4.5 5.6 4.5 8 4.5 9.4 11.5 11.2 11.5 12.6 11.5 14 10.4 14 8.3 14 6 12.7 4.5 11.2 4.5 8.8 4.5 7.4 11.5 5.1 11.5 3.3 11.5 2 11 2 10.5z" fill="none" stroke="#0866FF" strokeWidth="1.6" strokeLinejoin="round" /></svg>

/** Mistral: the stepped blocks, orange to red. */
const MISTRAL = <svg {...S}>{[['#FFD800', 2], ['#FFAF00', 5], ['#FF8205', 8], ['#FA500F', 11]].map(([c, y]) =>
  <g key={c as string} fill={c as string}><rect x="1.5" y={y as number} width="3" height="3" /><rect x="11.5" y={y as number} width="3" height="3" />
    {(y as number) >= 5 && <rect x="6.5" y={y as number} width="3" height="3" />}</g>)}</svg>

/** Qwen: the hexagonal star. */
const QWEN = <svg {...S}><path d="M8 1.5l5.6 3.25v6.5L8 14.5l-5.6-3.25v-6.5z M8 5l2.6 1.5v3L8 11 5.4 9.5v-3z" fill="#615CED" fillRule="evenodd" /></svg>

/** DeepSeek: the whale. */
const DEEPSEEK = <svg {...S}><path d="M1.5 8.5c1.2 3.3 4 5 7 5 3.3 0 5.6-2.3 6-5.5-1 1-2.3 1.2-3.3.6.8-1.2.9-2.9.1-4.1-.6 1.4-2 2.1-3.4 1.6C6.4 5.5 4.4 6.8 3.6 8.8 3 8.9 2.2 8.8 1.5 8.5z" fill="#4D6BFE" /></svg>

/** xAI (Grok): the slash through a ring. */
const XAI = <svg {...S}><path d="M3 13L13 3M6.5 3.5A5 5 0 0 0 4 11M9.5 12.5A5 5 0 0 0 12 5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>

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

// The icon is the model's maker (Codex is OpenAI's, a local Llama is Meta's), not the program that ran it
export type AgentKind = 'anthropic' | 'openai' | 'google' | 'meta' | 'mistral' | 'qwen' | 'deepseek' | 'xai' | 'shell' | 'editor' | 'other'
type Chat = { adapter?: string; mode?: string; by?: string; family?: string }

/** Which icon a chat gets: its mode first (no agent in it), then its newest reply's model, then its agent. */
export function agentKind(t: Chat): AgentKind {
  if (t.mode === 'shell') return 'shell'
  if (t.mode === 'editor') return 'editor'
  if (t.family && t.family in ICONS) return t.family as AgentKind
  if (t.by === 'claude' || t.adapter === 'claude-code') return 'anthropic'
  if (t.by === 'codex' || t.adapter === 'codex') return 'openai'
  if (t.by === 'gemini' || t.adapter === 'gemini') return 'google'
  return 'other'
}

const ICONS: Record<AgentKind, ReactElement> = { anthropic: CLAUDE, openai: OPENAI, google: GEMINI, meta: META, mistral: MISTRAL, qwen: QWEN,
  deepseek: DEEPSEEK, xai: XAI, shell: SHELL, editor: EDITOR, other: OTHER }
const MAKERS: Record<string, string> = { anthropic: 'Claude', openai: 'OpenAI', google: 'Gemini', meta: 'Llama', mistral: 'Mistral', qwen: 'Qwen',
  deepseek: 'DeepSeek', xai: 'Grok', shell: 'Shell', editor: 'Notes', other: 'Chat' }

export function AgentIcon({ t }: { t: Chat }) {
  const k = agentKind(t)
  const via = t.by === 'codex' || t.adapter === 'codex' ? 'Codex' : t.by === 'claude' || t.adapter === 'claude-code' ? 'Claude Code' : t.by === 'gemini' || t.adapter === 'gemini' ? 'Gemini CLI' : ''
  return <span className={`lic ai ai-${k}`} title={via && MAKERS[k] !== via ? `${MAKERS[k]} · ${via}` : MAKERS[k]}>{ICONS[k]}</span>
}
