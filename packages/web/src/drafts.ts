// Prompts being written: saved as you type (localStorage at once, the server shortly after), kept
// until sent, shown in the chat where they were begun and as ghost cards on the canvas. A prompt may
// be long and carefully written, so a save never loses text: the newest copy wins.
import { useSyncExternalStore } from 'react'
import { deleteDraft, getDrafts, putDraft, type Draft } from './api.ts'

const LS = 'prompt-tree.drafts'
let all: Record<string, Draft> = (() => { try { return JSON.parse(localStorage.getItem(LS) ?? '{}') } catch { return {} } })()
const subs = new Set<() => void>()
// Typing changes a draft every keystroke; what follows drafts (the chat's fields, the canvas's ghost
// cards) is drawn again only when a draft begins or goes, or its field is left: each notice redraws the
// whole app, which in a long chat took long enough that characters lagged seconds behind the keys.
// localStorage is written a moment after typing pauses (and at once as the page closes).
let stale = false, lsT = 0
const persist = () => { clearTimeout(lsT); lsT = 0; localStorage.setItem(LS, JSON.stringify(all)) }
addEventListener('pagehide', () => { if (lsT) persist() })
const changed = (quiet = false) => {
  if (quiet) { stale = true; if (!lsT) lsT = window.setTimeout(persist, 250); return }
  stale = false; persist(); subs.forEach(f => f())
}
const timers = new Map<string, number>()

getDrafts().then(server => {
  let mine = false
  for (const [k, d] of Object.entries(server)) if (!all[k] || all[k].updated < d.updated) { all = { ...all, [k]: d }; mine = true }
  for (const d of Object.values(all)) if (!server[d.key] || server[d.key].updated < d.updated) putDraft(d).catch(() => {})
  if (mine) changed()
}, () => {})

export const drafts = {
  get: (key: string): Draft | undefined => all[key],
  save(key: string, parent: string, text: string, model: string) {
    const d: Draft = { key, parent, text, model, updated: new Date().toISOString() }
    const had = all[key]
    all = { ...all, [key]: d }
    changed(!!had && had.model === model)            // (more text in a draft already there: no redraw)
    clearTimeout(timers.get(key))
    timers.set(key, window.setTimeout(() => putDraft(d).catch(() => {}), 400))
  },
  remove(key: string) {
    if (!all[key]) return
    const { [key]: _, ...rest } = all
    all = rest
    changed()
    clearTimeout(timers.get(key))
    deleteDraft(key).catch(() => {})
  },
  /** The prompts being written at a chat's end (`from`, and the commands put above it: `from#…`) follow it
   *  to its new end. With none in the field itself, the first command takes its place. */
  move(from: string, to: string) {
    if (from === to) return
    const mine = Object.keys(all).filter(k => k === from || k.startsWith(`${from}#`)).sort()
    if (!mine.length) return
    const lead = all[from] ? from : mine[0], next = { ...all }
    for (const k of mine) {
      const d = all[k], key = k === lead ? to : to + (k === from ? '' : k.slice(from.length))
      delete next[k]; clearTimeout(timers.get(k)); deleteDraft(k).catch(() => {})
      if (!next[key]?.text.trim()) { next[key] = { ...d, key, parent: to, updated: new Date().toISOString() }; putDraft(next[key]).catch(() => {}) }
    }
    all = next
    changed()
  },
  /** A field left: what was typed in it shows wherever drafts are (once, now). */
  settle() { if (stale) changed() },
}

// (a save still pending when the page closes is in localStorage, and goes to the server on the next load)

export function useDrafts(): Record<string, Draft> {
  return useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f) }, () => all)
}
