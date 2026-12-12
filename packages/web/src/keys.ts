// Keyboard shortcuts, in one place: each action's default, the user's own (kept in localStorage), and
// whether a key event is it. A combo is written `mod+shift+k` (mod: ⌘ on a Mac, Ctrl elsewhere).
import { useSyncExternalStore } from 'react'

export type Where = 'canvas' | 'chat' | 'anywhere'
export interface Action { id: string; label: string; def: string; where: Where }

export const ACTIONS: Action[] = [
  { id: 'new', label: 'New prompt', def: 'n', where: 'anywhere' },
  { id: 'list', label: 'Show or hide the file list', def: 'f', where: 'anywhere' },
  { id: 'zoom1', label: 'Zoom to 100 %', def: '1', where: 'canvas' },
  { id: 'palette', label: 'Command palette: open anything, run any action', def: 'mod+k', where: 'anywhere' },
  { id: 'quick', label: 'Quick open: a chat, document or folder by name', def: 'mod+p', where: 'anywhere' },
  { id: 'search', label: 'Search', def: 'mod+f', where: 'anywhere' },
  { id: 'folder', label: 'Choose the workspace folder', def: 'mod+o', where: 'anywhere' },
  { id: 'newIn', label: 'New chat in this folder', def: 'mod+shift+o', where: 'anywhere' },
  { id: 'toAgent', label: 'Prompt field: chat with an agent', def: 'mod+alt+a', where: 'chat' },
  { id: 'toEditor', label: 'Prompt field: the editor (a note, or code in a script)', def: 'mod+alt+e', where: 'chat' },
  { id: 'toShell', label: 'Prompt field: the shell', def: 'mod+alt+t', where: 'chat' },
  { id: 'nextKind', label: 'Prompt field: next of chat, editor and shell', def: 'mod+.', where: 'chat' },
  { id: 'ask', label: 'Ask about the selected passage', def: 'mod+shift+k', where: 'chat' },
  { id: 'note', label: 'Annotate the selected passage', def: 'mod+shift+l', where: 'chat' },
]

const LS = 'pt.keys'
let mine: Record<string, string> = (() => { try { return JSON.parse(localStorage.getItem(LS) ?? '{}') } catch { return {} } })()
const subs = new Set<() => void>()
const changed = () => { localStorage.setItem(LS, JSON.stringify(mine)); subs.forEach(f => f()) }

export const keyOf = (id: string) => mine[id] ?? ACTIONS.find(a => a.id === id)?.def ?? ''
export function setKey(id: string, combo: string | null) {
  const { [id]: _, ...rest } = mine
  mine = combo === null || combo === ACTIONS.find(a => a.id === id)?.def ? rest : { ...rest, [id]: combo }
  changed()
}
export function useKeys(): Record<string, string> {
  return useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f) }, () => mine)
}

/** The combo a key event makes ('' for a lone modifier). Letters and digits by their key's place, so
 *  ⌥ and ⇧ don't change them. */
export function comboOf(e: KeyboardEvent | React.KeyboardEvent): string {
  if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return ''
  const k = /^Key([A-Z])$/.exec(e.code)?.[1].toLowerCase() ?? /^Digit(\d)$/.exec(e.code)?.[1] ?? e.key.toLowerCase()
  return `${e.metaKey || e.ctrlKey ? 'mod+' : ''}${e.altKey ? 'alt+' : ''}${e.shiftKey ? 'shift+' : ''}${k === ' ' ? 'space' : k}`
}

/** Whether a key event is the action's shortcut. Plain keys don't count while typing in a field. */
export function is(e: KeyboardEvent, id: string): boolean {
  const c = keyOf(id)
  if (!c || e.repeat || comboOf(e) !== c) return false
  if (!c.includes('mod+') && (e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable], .cm-editor')) return false
  return true
}

const MAC = /Mac|iP/.test(navigator.platform)
/** A combo as it is shown: ⌘⇧K on a Mac, Ctrl+Shift+K elsewhere. */
export function pretty(c: string): string {
  if (!c) return '—'
  const p = c.split('+'), k = p.pop()!, key = k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1)
  return MAC ? p.map(m => ({ mod: '⌘', alt: '⌥', shift: '⇧' } as Record<string, string>)[m]).join('') + key
    : [...p.map(m => ({ mod: 'Ctrl', alt: 'Alt', shift: 'Shift' } as Record<string, string>)[m]), key].join('+')
}
