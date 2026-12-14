// A reply as it comes: Claude Code's stream-json (with partial messages: text and thinking token by
// token), a local model's or the API's pt_text / pt_thinking. Folded into one state, shown the same way
// in a chat, a new chat and an ask note: the text so far, what it is thinking, the steps it takes, its
// to-do list.

export interface Step { id?: string; name: string; arg: string; done?: boolean; error?: boolean }
export interface Todo { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string }
export interface Live {
  out: string[]          // finished text blocks
  partial: string        // the text block being written
  thinking: string       // the thinking being written (or the last), '' if none
  thinkingNow: boolean   // thinking is what is coming in now
  steps: Step[]
  todos: Todo[] | null
  asks: Ask[]            // permission questions waiting for the user (perms.ts)
  queued?: boolean       // waiting for a turn running from the same place to end
}
/** An agent's question: may it use this tool so? `rule`: what "always" would add (Claude Code). */
export interface Ask { id: string; agent: 'claude' | 'codex' | 'gemini'; tool: string; input: any; kind?: string; rule?: string | null }
export const liveInit = (): Live => ({ out: [], partial: '', thinking: '', thinkingNow: false, steps: [], todos: null, asks: [] })

export const toolVerb = (n: string) => ({ Read: 'Reading', Grep: 'Searching', Glob: 'Looking for files', Bash: 'Running', WebSearch: 'Searching the web',
  WebFetch: 'Reading a page', Edit: 'Editing', Write: 'Writing', MultiEdit: 'Editing', NotebookEdit: 'Editing a notebook', Task: 'Running an agent',
  Agent: 'Running an agent', TodoWrite: 'Updating its to-do list' } as Record<string, string>)[n] ?? `Using ${n.replace(/^mcp__[^_]+__/, '')}`
export const toolArg = (i: any) => {
  if (i?.command) return String(i.command).split('\n')[0].slice(0, 70)
  const v = i?.file_path ?? i?.notebook_path ?? i?.pattern ?? i?.query ?? i?.url ?? i?.description ?? i?.prompt
  return v ? String(v).split('/').at(-1)!.slice(0, 60) : ''
}
export const lastLine = (t: string) => t.trim().split('\n').filter(Boolean).at(-1)?.replace(/^[#*\s]+|\*+$/g, '').slice(0, 90) ?? ''

/** One event in. */
export function liveStep(l: Live, e: any): Live {
  if (e.type === 'pt_permission') return l.asks.some(a => a.id === e.id) ? l : { ...l, asks: [...l.asks, { id: e.id, agent: e.agent, tool: e.tool, input: e.input, kind: e.kind, rule: e.rule }] }
  if (e.type === 'pt_queued') return { ...l, queued: true }
  if (l.queued && e.type !== 'pt_done') l = { ...l, queued: false }
  if (e.type === 'pt_permission_done') return { ...l, asks: l.asks.filter(a => a.id !== e.id) }
  if (e.type === 'pt_text') return { ...l, out: [e.text], partial: '', thinkingNow: false }
  if (e.type === 'pt_thinking') return { ...l, thinking: e.text, thinkingNow: true }
  if (e.type === 'stream_event') {                  // partial: a block starts, grows
    const ev = e.event ?? {}
    if (ev.type === 'content_block_start' && ev.content_block?.type === 'thinking') return { ...l, thinking: '', thinkingNow: true }
    if (ev.type === 'content_block_start' && ev.content_block?.type === 'text') return { ...l, partial: '', thinkingNow: false }
    if (ev.type === 'content_block_delta') {
      if (ev.delta?.type === 'text_delta') return { ...l, partial: l.partial + ev.delta.text, thinkingNow: false }
      if (ev.delta?.type === 'thinking_delta') return { ...l, thinking: l.thinking + ev.delta.thinking, thinkingNow: true }
    }
    return l
  }
  if (e.type === 'assistant') {                     // a finished block (Claude Code sends them one by one)
    let n = l
    for (const c of e.message?.content ?? []) {
      if (c.type === 'text' && c.text) n = { ...n, out: [...n.out, c.text], partial: '', thinkingNow: false }
      else if (c.type === 'thinking') n = { ...n, thinking: c.thinking || n.thinking, thinkingNow: false }
      else if (c.type === 'tool_use') {
        n = { ...n, thinkingNow: false, steps: [...n.steps, { id: c.id, name: c.name, arg: toolArg(c.input) }] }
        if (c.name === 'TodoWrite' && Array.isArray(c.input?.todos)) n = { ...n, todos: c.input.todos }
      }
    }
    return n
  }
  if (e.type === 'user') {                          // tool results: a step is done
    const res = (e.message?.content ?? []).filter((c: any) => c.type === 'tool_result')
    if (!res.length) return l
    return { ...l, steps: l.steps.map(s => { const r = res.find((x: any) => x.tool_use_id === s.id); return r ? { ...s, done: true, error: !!r.is_error } : s }) }
  }
  return l
}

/** The text so far (finished blocks and the one being written). */
export const liveText = (l: Live) => [...l.out, ...(l.partial ? [l.partial] : [])].join('\n\n')
/** One line: what it is doing now. */
export const liveStatus = (l: Live) => {
  const s = l.steps.at(-1)
  if (l.thinkingNow) return l.thinking ? lastLine(l.thinking) : 'Thinking'
  if (s && !s.done) return `${toolVerb(s.name)} ${s.arg}`.trim()
  return ''
}

