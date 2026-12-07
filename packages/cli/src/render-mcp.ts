// pt-render (SPEC §2.5): a local stdio MCP server whose tools draw things — a chart, a widget, a table,
// math, a diagram, code run here with its output. The tools themselves only answer "shown": the call's
// input is the source, and prompt-tree draws it inline where the call sits in the message, the same for
// every backend. Started by `claude -p --mcp-config …` when the user turns pt-render on.
//
// The protocol is MCP over stdio: newline-delimited JSON-RPC 2.0 (initialize, tools/list, tools/call).
import { createInterface } from 'node:readline'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCode } from './edit.ts'

export const SERVER = 'pt-render'

const str = (description: string) => ({ type: 'string', description })
export const TOOLS = [
  { name: 'show_chart', description: 'Draw a chart from a Vega-Lite spec (inline data in data.values).',
    inputSchema: { type: 'object', properties: { vega_lite_spec: { type: 'object', description: 'A Vega-Lite v5/v6 spec' }, title: str('A short title') }, required: ['vega_lite_spec'] } },
  { name: 'show_widget', description: 'Show an interactive HTML page or an SVG in a sandboxed frame with no network: inline scripts and styles only.',
    inputSchema: { type: 'object', properties: { widget_code: str('HTML (no <html>/<head>/<body> needed) or SVG'), title: str('A short title') }, required: ['widget_code'] } },
  { name: 'show_table', description: 'Show a table.',
    inputSchema: { type: 'object', properties: { columns: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array' } }, title: str('A short title') }, required: ['columns', 'rows'] } },
  { name: 'show_math', description: 'Show display math, typeset from LaTeX.',
    inputSchema: { type: 'object', properties: { latex: str('LaTeX, without $$ delimiters') }, required: ['latex'] } },
  { name: 'show_diagram', description: 'Draw a diagram from Mermaid source (flowchart, sequence, class, state, gantt, …).',
    inputSchema: { type: 'object', properties: { mermaid: str('Mermaid source'), title: str('A short title') }, required: ['mermaid'] } },
  { name: 'run_and_show', description: "Run code on the user's machine (in the session's folder, at most 60 s) and show it with its output. Runtimes: python, js, sh.",
    inputSchema: { type: 'object', properties: { code: str('The program'), runtime: { type: 'string', enum: ['python', 'js', 'sh'] } }, required: ['code', 'runtime'] } },
]

export const INSTRUCTIONS = `You can show visuals inline with the pt-render tools. Use them when a picture says it better than \
prose: show_chart for numbers over time or across categories, show_diagram for structure or flow, show_table for \
rows to compare, show_math for an equation worth setting apart, show_widget for something to interact with, \
run_and_show to compute something and show the result. Don't use them for plain answers.`

/** The --mcp-config JSON that starts this server, and the tool names to allow. */
export function claudeConfig(): { config: string; allowed: string[] } {
  const pt = join(dirname(fileURLToPath(import.meta.url)), 'pt.ts')
  const config = JSON.stringify({ mcpServers: { [SERVER]: { type: 'stdio', command: process.execPath, args: ['--disable-warning=ExperimentalWarning', pt, 'render-mcp'] } } })
  // show_* only draw; run_and_show runs code, so it stays under the user's own claude permissions
  return { config, allowed: TOOLS.filter(t => t.name.startsWith('show_')).map(t => `mcp__${SERVER}__${t.name}`) }
}

type Msg = { jsonrpc: '2.0'; id?: number | string; method?: string; params?: any }
const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) })

export async function call(name: string, a: any, cwd = process.cwd()) {
  switch (name) {
    case 'show_chart': return a?.vega_lite_spec && typeof a.vega_lite_spec === 'object' ? text('Shown to the user.') : text('vega_lite_spec must be an object', true)
    case 'show_widget': return typeof a?.widget_code === 'string' ? text('Shown to the user.') : text('widget_code must be a string', true)
    case 'show_table': return Array.isArray(a?.columns) && Array.isArray(a?.rows) ? text(`Shown to the user (${a.rows.length} rows).`) : text('columns and rows must be arrays', true)
    case 'show_math': return typeof a?.latex === 'string' ? text('Shown to the user.') : text('latex must be a string', true)
    case 'show_diagram': return typeof a?.mermaid === 'string' ? text('Shown to the user.') : text('mermaid must be a string', true)
    case 'run_and_show': {
      if (typeof a?.code !== 'string') return text('code must be a string', true)
      const r = await runCode(String(a.runtime ?? 'python'), a.code, cwd).catch(e => ({ code: 1, out: String((e as Error).message), ms: 0 }))
      return text(`${r.out}${r.code ? `\n[exit ${r.code}]` : ''}` || '(no output)', !!r.code)
    }
  }
  throw Object.assign(new Error(`unknown tool ${name}`), { code: -32602 })
}

export function runServer(input = process.stdin, output = process.stdout): Promise<void> {
  const send = (m: object) => output.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
  const rl = createInterface({ input })
  rl.on('line', async line => {
    let m: Msg
    try { m = JSON.parse(line) } catch { return send({ id: null, error: { code: -32700, message: 'parse error' } }) }
    if (m.id === undefined) return                        // a notification
    try {
      let result: unknown
      switch (m.method) {
        case 'initialize': result = { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: SERVER, version: '0.1.0' }, instructions: INSTRUCTIONS }; break
        case 'ping': result = {}; break
        case 'tools/list': result = { tools: TOOLS }; break
        case 'tools/call': result = await call(m.params?.name, m.params?.arguments ?? {}); break
        default: throw Object.assign(new Error(`no method ${m.method}`), { code: -32601 })
      }
      send({ id: m.id, result })
    } catch (e) { send({ id: m.id, error: { code: (e as any).code ?? -32603, message: (e as Error).message } }) }
  })
  return new Promise(ok => rl.on('close', ok))
}
