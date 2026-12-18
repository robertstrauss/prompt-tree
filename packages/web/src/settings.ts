// View settings, kept in localStorage.
import { useCallback, useState } from 'react'
import type { Visual } from '../../core/src/turns.ts'

export interface Settings {
  expandCompacted: boolean   // show the turns before each context compaction
  foldWork: boolean          // an agent's work (tool calls, images it fetched, notes along the way) folded: only its answer shows
  subagents: boolean         // subagent branches, and sessions other agents started
  archived: boolean          // chats archived from the list (⋯ → Archive)
  checks: boolean            // automated checks other agents ran (Codex's guardian reviews, safety monitors)
  guessedLinks: boolean      // link headless runs found only by timing (`cli?`); off: they stand alone
  previews: boolean          // images, markdown files and widgets on cards
  cardMeta: boolean          // timestamps, models and tool counts on cards
  hoverPreview: boolean
  axisSnap: boolean          // scrolling close to an axis snaps to it
  dotGrid: boolean
  timeline: boolean
  gitSidebar: boolean
  automated: boolean         // task notifications, slash commands and their output: thin lines (off: hidden)
  dark: boolean              // dark mode
  citations: boolean         // documents: wires from a reference list to the documents it cites
  renderTools: boolean       // offer Claude Code the pt-render tools (charts, diagrams, widgets) when sending
  physics: boolean           // graph mode: cards move on springs (off: they stay where the layout put them)
  railVisuals: boolean       // minimap density: visuals at full width under each title (off: compact)
  /** What a new chat's prompt field sends to: 'editor', 'shell', or a model id. In a chat, its fields
   *  keep the chat's own (the model, the editor or the shell of the turn they follow). */
  defaultNew: string
  // which kinds of rich output the previews show (kept while previews are off)
  showImages: boolean
  showEquations: boolean
  showWidgets: boolean
  showPdfs: boolean
  showMarkdown: boolean
  showFiles: boolean
  showTables: boolean
  showCode: boolean
}

export const DEFAULTS: Settings = {
  expandCompacted: false, foldWork: true, subagents: true, checks: false, archived: false, guessedLinks: true, previews: true, cardMeta: false,
  hoverPreview: true, axisSnap: true, dotGrid: true, timeline: false, gitSidebar: false, automated: false, dark: false, renderTools: false, citations: true, physics: true, railVisuals: false, defaultNew: 'claude-opus-5-5',
  showImages: true, showEquations: true, showWidgets: true, showPdfs: true, showMarkdown: true, showFiles: true, showTables: true, showCode: true,
}

/** The on/off settings. */
export type Flag = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings]

export const KINDS: { key: Flag; label: string }[] = [
  { key: 'showImages', label: 'Images' },
  { key: 'showEquations', label: 'Equations' },
  { key: 'showWidgets', label: 'Widgets, charts, diagrams' },
  { key: 'showTables', label: 'Tables' },
  { key: 'showCode', label: 'Code blocks' },
  { key: 'showPdfs', label: 'PDFs' },
  { key: 'showMarkdown', label: 'Markdown files' },
  { key: 'showFiles', label: 'All other files' },
]

export const visualKind = (v: Visual): Flag =>
  v.k === 'image' ? 'showImages' : v.k === 'eq' ? 'showEquations' : v.k === 'widget' || v.k === 'fence' ? 'showWidgets' : v.k === 'md' ? 'showMarkdown'
  : v.k === 'table' ? 'showTables' : v.k === 'code' ? 'showCode'
  : v.k === 'page' || /\.pdf$/i.test(v.name) ? 'showPdfs' : 'showFiles'

/** Shown in the settings pane; `advanced` ones sit in a section that must be opened, with a hint. */
export const LABELS: { key: Flag; label: string; hint?: string; advanced?: boolean }[] = [
  { key: 'foldWork', label: 'Fold an agent\'s work', hint: 'Tool calls, images it fetched for itself and its notes along the way fold under ▸; only its answer (and charts it drew for you) shows' },
  { key: 'expandCompacted', label: 'Show compacted context' },
  { key: 'subagents', label: 'Show subagent branches' },
  { key: 'archived', label: 'Show archived chats' },
  { key: 'checks', label: 'Show automated checks', hint: 'Reviews an agent ran before acting (Codex approval reviews, safety monitors), as branches where they ran' },
  { key: 'citations', label: 'Citation wires', hint: 'Documents: a wire from a reference list to each document it cites (titles and DOIs, from Zotero when there is a library)' },
  { key: 'physics', label: 'Graph physics', hint: 'Graph mode: linked cards pull together and settle; a dragged card pulls its links along and stays where it is dropped (double-click its grip to let go)' },
  { key: 'hoverPreview', label: 'Hover preview' },
  { key: 'dotGrid', label: 'Dot grid' },
  { key: 'previews', label: 'Card previews' },
  { key: 'automated', label: 'Show automated events', advanced: true, hint: 'Task notifications, slash commands and their output, as thin lines' },
  { key: 'cardMeta', label: 'Timestamps and tool counts on cards', advanced: true },
  { key: 'axisSnap', label: 'Snap scrolling to an axis', advanced: true, hint: 'A scroll close to horizontal or vertical moves along that axis only' },
  { key: 'renderTools', label: 'Render tools for Claude Code', advanced: true,
    hint: 'Offer the pt-render tools (show_chart, show_diagram, show_table, show_math, show_widget, run_and_show) to runs started here; they draw inline' },
  { key: 'guessedLinks', label: 'Link headless runs by timing', advanced: true,
    hint: 'Attach `claude -p` runs to the shell call running when they began, when the command does not name the prompt' },
]

const KEY = 'prompt-tree.settings'
/** The settings as saved (for code outside React's tree of them). */
export const readSettings = (): Settings => { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return DEFAULTS } }

export function useSettings(): [Settings, <K extends keyof Settings>(k: K, v: Settings[K]) => void] {
  const [s, setS] = useState<Settings>(() => {
    try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return DEFAULTS }
  })
  const set = useCallback(<K extends keyof Settings>(k: K, v: Settings[K]) => setS(prev => {
    const next = { ...prev, [k]: v }
    localStorage.setItem(KEY, JSON.stringify(next))
    return next
  }), [])
  return [s, set]
}
