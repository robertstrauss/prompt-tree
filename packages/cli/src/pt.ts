#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// pt — prompt-tree command line (SPEC milestone 1): import, ls, show, context, export, search.
import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { resolve } from 'node:path'
import {
  Store, Index, claudeCode, chatgpt, codex, markdown, path, transcript, toAnthropic, toOpenAI, exportTree, preview,
  type Tree, type Node,
} from '../../core/src/mod.ts'
import { serve } from './serve.ts'
import { runServer } from './render-mcp.ts'

const HELP = `pt — prompt-tree

  pt import claude-code [file …]     Claude Code sessions (default: all of ~/.claude/projects); re-run to pick up new turns
  pt import chatgpt <conversations.json>
  pt import markdown <file.md …>     markdown notebooks: each timestamped heading (## 2026-12-05 14:30 Title) a node
  pt import codex [file …]           Codex CLI sessions (default: all of ~/.codex/sessions); re-run to pick up new turns
  pt ls [-n 30]                      trees, most recent first
  pt show <tree|node> [--full]       a tree's branches, or one node
  pt context <node> [--format transcript|json|anthropic|openai]
  pt export <tree> [-o file]         back to the source format, byte for byte
  pt search <words…>                 full-text search
  pt reindex                         rebuild index.sqlite from the logs
  pt serve [--port 4777]             the canvas, at the address it prints (with its access token)
  pt render-mcp                      the pt-render MCP server on stdio (charts, diagrams, tables, math, widgets)

  Ids can be shortened to any unique prefix. Store: $PT_HOME or ~/.prompt-tree`

const { values: opt, positionals: [cmd, ...args] } = parseArgs({
  allowPositionals: true,
  options: {
    format: { type: 'string', short: 'f', default: 'transcript' },
    out: { type: 'string', short: 'o' },
    n: { type: 'string', short: 'n', default: '30' },
    full: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h' },
    port: { type: 'string', default: '4777' },
  },
})

const store = new Store()
const index = () => { const ix = new Index(store); ix.sync(); return ix }
const die = (msg: string): never => { console.error(`pt: ${msg}`); process.exit(1) }
const short = (id: string) => id.slice(-8)        // the random part differs between siblings; the time part doesn't
const when = (ts: string) => ts?.replace('T', ' ').slice(0, 16) ?? ''

function find(prefix: string | undefined) {
  if (!prefix) die('which id?')
  const ix = index()
  // node ids are shown by their last 8 chars, so accept suffixes as well as prefixes
  let hits = ix.resolve(prefix!)
  if (!hits.length) hits = (ix.db.prepare('select id, tree from nodes where id like ? limit 5').all('%' + prefix!.toUpperCase()) as any[]).map(r => ({ type: 'node' as const, ...r }))
  if (!hits.length) die(`nothing matches ${prefix}`)
  if (hits.length > 1 && !hits.some(h => h.id === prefix)) die(`${prefix} is ambiguous: ${hits.map(h => h.id).join(', ')}`)
  return hits.find(h => h.id === prefix) ?? hits[0]
}

function main() {
  if (!cmd || opt.help) return console.log(HELP)
  switch (cmd) {
    case 'import': {
      const [kind, ...files] = args
      if (kind === 'claude-code' || kind === 'cc') {
        const list = files.length ? files : claudeCode.sessionFiles()
        let added = 0, trees = 0
        for (const f of list) {
          const r = claudeCode.importClaudeCode(store, f)
          if (r.skipped) console.error(`pt: ${f}: ${r.skipped}`)
          if (r.added) trees++
          added += r.added
        }
        index()
        console.log(`claude-code: ${list.length} sessions read, ${added} new nodes in ${trees} trees`)
      } else if (kind === 'chatgpt') {
        if (!files[0]) die('give the path to conversations.json')
        const rs = files.flatMap(f => chatgpt.importChatGPT(store, f))
        index()
        console.log(`chatgpt: ${rs.length} conversations, ${rs.reduce((s, r) => s + r.added, 0)} new nodes`)
      } else if (kind === 'codex') {
        const list = files.length ? files : codex.sessionFiles()
        let added = 0, trees = 0
        for (const f of list) {
          const r = codex.importCodex(store, f)
          if (r.skipped) console.error(`pt: ${f}: ${r.skipped}`)
          if (r.added) trees++
          added += r.added
        }
        index()
        console.log(`codex: ${list.length} sessions read, ${added} new nodes in ${trees} trees`)
      } else if (kind === 'markdown' || kind === 'md') {
        if (!files.length) die('give one or more .md files')
        const rs = files.map(f => markdown.importMarkdown(store, resolve(f)))
        index()
        console.log(`markdown: ${rs.filter(r => r.sections).length} notebooks, ${rs.reduce((s, r) => s + r.sections, 0)} timestamped sections`)
      } else die(`unknown source ${kind ?? ''} (claude-code | chatgpt | codex | markdown)`)
      return
    }
    case 'ls': {
      for (const t of index().trees().slice(0, Number(opt.n))) {
        console.log(`${when(t.last_ts)}  ${String(t.nodes).padStart(5)}  ${t.id.padEnd(40)}  ${t.title ?? ''}`)
      }
      return
    }
    case 'show': {
      const hit = find(args[0])
      const tree = store.load(hit.tree)
      if (hit.type === 'tree') return showTree(tree)
      const n = tree.nodes.get(hit.id)!
      console.log(JSON.stringify({ ...n, children: tree.children.get(n.id) ?? [] }, null, 2))
      return
    }
    case 'context': {
      const hit = find(args[0])
      if (hit.type !== 'node') die('context needs a node id')
      const nodes = path(store.load(hit.tree), hit.id)
      let out: string
      switch (opt.format) {
        case 'transcript': out = transcript(nodes); break
        case 'json': out = JSON.stringify(nodes, null, 2); break
        case 'anthropic': out = JSON.stringify(toAnthropic(store, nodes), null, 2); break
        case 'openai': out = JSON.stringify(toOpenAI(store, nodes), null, 2); break
        default: return die(`unknown format ${opt.format}`)
      }
      emit(out)
      return
    }
    case 'export': {
      const hit = find(args[0])
      emit(exportTree(store, store.load(hit.tree)).data)
      return
    }
    case 'search': {
      if (!args.length) die('search for what?')
      for (const r of index().search(args.join(' '), Number(opt.n))) {
        console.log(`${short(r.id)}  ${when(r.ts)}  ${(r.role ?? '').padEnd(9)} ${r.snip.replace(/\s+/g, ' ')}   (${r.tree})`)
      }
      return
    }
    case 'reindex': {
      const ix = Index.rebuild(store)
      console.log(`indexed ${ix.trees().length} trees`)
      return
    }
    case 'render-mcp': {                 // the pt-render MCP server on stdio (started by claude)
      void runServer()
      return
    }
    case 'serve': {
      serve(store, Number(opt.port))
      return
    }
    default: die(`unknown command ${cmd}\n\n${HELP}`)
  }
}

function emit(data: string | Buffer) {
  if (opt.out) writeFileSync(opt.out, data)
  else process.stdout.write(typeof data === 'string' && !data.endsWith('\n') ? data + '\n' : data)
}

/** Branch outline, git-graph style in text: linear runs collapse unless --full. */
function showTree(tree: Tree) {
  console.log(`${tree.info.id}  ${(tree.meta.title as string) ?? tree.info.title ?? ''}  (${tree.nodes.size} nodes)`)
  const line = (n: Node, pre: string) =>
    console.log(`${pre}${short(n.id)} ${when(n.ts)} ${(n.role ?? n.kind).padEnd(9)} ${preview(n, 90)}`)
  const walk = (id: string, pre: string, cont: string) => {
    let n = tree.nodes.get(id)!
    line(n, pre)
    let skipped = 0
    for (;;) {
      const kids = tree.children.get(n.id) ?? []
      if (kids.length !== 1) {
        if (skipped > 1) console.log(`${cont}  ⋮ ${skipped - 1} more`)
        if (skipped) line(n, cont)          // the branch point or leaf itself
        kids.forEach((k, i) => {
          const last = i === kids.length - 1
          walk(k, cont + (last ? '└─ ' : '├─ '), cont + (last ? '   ' : '│  '))
        })
        return
      }
      n = tree.nodes.get(kids[0])!
      if (opt.full || n.kind === 'message' && n.role === 'user' && !n.meta?.is_meta) {
        if (skipped) console.log(`${cont}  ⋮ ${skipped} more`)
        skipped = 0
        line(n, cont)
      } else skipped++
    }
  }
  for (const r of tree.roots) walk(r, '', '')
}

main()
