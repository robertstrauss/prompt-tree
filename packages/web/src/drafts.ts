// Prompts being written: saved as you type (localStorage at once, the server shortly after), kept
// until sent, shown in the chat where they were begun and as ghost cards on the canvas. A prompt may
// be long and carefully written, so a save never loses text: the newest copy wins.
import { useSyncExternalStore } from 'react'
import { deleteDraft, getDrafts, putDraft, type Draft } from './api.ts'

const LS = 'prompt-tree.drafts'
let all: Record<string, Draft> = (() => { try { return JSON.parse(localStorage.getItem(LS) ?? '{}') } catch { return {} } })()
const subs = new Set<() => void>()
const changed = () => { localStorage.setItem(LS, JSON.stringify(all)); subs.forEach(f => f()) }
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
    all = { ...all, [key]: d }
    changed()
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
}

// (a save still pending when the page closes is in localStorage, and goes to the server on the next load)

export function useDrafts(): Record<string, Draft> {
  return useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f) }, () => all)
}
