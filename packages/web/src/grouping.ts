// How a turn's nodes are drawn (SPEC §15.aa): messages as they are, an agent's steps (tool calls and
// results, thinking) in runs under ▸; with `foldWork`, everything the agent did before its answer.
import type { PathNode } from './api.ts'

export type Item = { type: 'msg'; node: PathNode } | { type: 'steps'; nodes: PathNode[] }

/** pt-render's tools (SPEC §2.5), under any MCP prefix: their input is drawn, not listed. */
const RENDER = /(?:^|__)(show_chart|show_table|show_math|show_diagram|run_and_show)$/
export const renderTool = (name: string) => name.match(RENDER)?.[1]
/** The ids of run_and_show calls seen, so their results (the output) show beside them. */
export const runCalls = new Set<string>()

export function group(nodes: PathNode[], foldWork = false): Item[] {
  const out: Item[] = []
  const drawn = new Set<string>()                  // show_* calls: their results only say "shown"
  for (const n of nodes) for (const b of n.content) if (b.t === 'tool_use') { const t = renderTool(b.name); if (t === 'run_and_show') runCalls.add(b.id); else if (t) drawn.add(b.id) }
  nodes = nodes.filter(n => !(n.content.length && n.content.every(b => b.t === 'tool_result' && drawn.has(b.for) && !b.is_error)))
  const rich = (n: PathNode) => n.content.some(b => b.t === 'image' || (b.t === 'tool_use' && (/show_widget$/.test(b.name) || !!renderTool(b.name)))
    || (b.t === 'tool_result' && (runCalls.has(b.for) || b.content.some(c => c.t === 'image'))))
  const isStep = (n: PathNode) => !rich(n) && (n.kind === 'tool_call' || n.kind === 'tool_result' || !!n.meta?.is_meta
    || (n.content.length > 0 && n.content.every(b => b.t === 'thinking')))
  // folded: everything before the answer (its last message with text), but the prompt and what it
  // drew for the reader (charts, widgets, run_and_show), is one group under ▸
  const drew = (n: PathNode) => n.content.some(b => (b.t === 'tool_use' && (/show_widget$/.test(b.name) || !!renderTool(b.name))) || (b.t === 'tool_result' && runCalls.has(b.for)))
  const said = (n: PathNode) => n.role === 'assistant' && n.kind === 'message' && n.content.some(b => b.t === 'text' && b.md.trim())
  const answer = foldWork ? nodes.findLastIndex(said) : -1
  const folded = (n: PathNode, i: number) => foldWork && answer >= 0 && i !== answer && !drew(n) && !(n.role === 'user' && n.kind === 'message') && n.actor?.agent !== 'shell' && n.actor?.agent !== 'editor'
  for (const [i, n] of nodes.entries()) {
    if (folded(n, i) || isStep(n)) {
      const last = out.at(-1)
      if (last?.type === 'steps') last.nodes.push(n)
      else out.push({ type: 'steps', nodes: [n] })
    } else out.push({ type: 'msg', node: n })
  }
  return out
}
