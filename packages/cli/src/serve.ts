// pt serve: JSON API over the store, and the built web UI. Local only (127.0.0.1).
import { execFileSync, spawn } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir, release as osRelease } from 'node:os'
import { dirname, extname, isAbsolute, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { createHash, randomUUID } from 'node:crypto'
import * as gitx from './git.ts'
import * as agent from './agent.ts'
import * as local from './local.ts'
import * as anthropic from './anthropic.ts'
import * as edit from './edit.ts'
import * as modes from './modes.ts'
import * as docs from './docs.ts'
import * as conns from './connections.ts'
import * as cites from './citations.ts'
import * as eqocr from './eqocr.ts'
import * as workspace from './workspace.ts'
import * as thumbs from './thumbs.ts'
import { relocator } from './moved.ts'
import * as items from './items.ts'
import { syncer } from './sync.ts'
import { runIn, complete, promptAt } from './shell.ts'
import * as clis from './clis.ts'
import { auth } from './auth.ts'
import { usageOf } from './usage.ts'
import * as detach from './detach.ts'
import * as perms from './perms.ts'
import { onPath } from './connections.ts'
import { Embeddings, embedModel } from './embed.ts'
import { Index, Store, ancestry, ulid, pageOf, claudeCode, codex, gemini, markdown, filePart, sourceForFile, sourceOf, branchOf, graph, path, seedPrompt, splitSeed, stickyPrompt, transcript, catchUp, pickUp, type Event, type Graph, type Node, type Tree } from '../../core/src/mod.ts'

const WEB = fileURLToPath(new URL('../../web/dist/', import.meta.url))
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json',
}

export function serve(store: Store, port = 4777) {
  // trees are cached and reloaded only when their log grows
  const cache = new Map<string, { size: number; tree: Tree }>()
  const get = (id: string) => {
    const size = store.treeSize(id)
    let c = cache.get(id)
    if (!c || c.size !== size) {
      const tree = store.load(id)
      c = { size, tree }
      cache.set(id, c)
    }
    return c
  }

  const moved = relocator(store.home)
  let graphCache: Graph | null = null, graphKey = '\0'   // (not any store's key: an empty store's is '', and its graph is built too)
  const currentGraph = () => {
    const ids = store.treeIds()
    const key = ids.map(id => `${id}:${store.treeSize(id)}`).join(',')
    if (key !== graphKey) {
      graphCache = graph(ids.map(id => get(id).tree)); graphKey = key
      // a chat whose folder was moved sits where the folder is now (moved.ts)
      moved.learn([...new Set(graphCache.trees.map(t => t.cwd).filter((c): c is string => !!c))])
      for (const t of graphCache.trees) if (t.cwd) { const w = moved.where(t.cwd); if (w !== t.cwd) { t.moved_from = t.cwd; t.cwd = w } }
    }
    return graphCache!
  }
  let index: Index | null = null
  let emb: Embeddings | null = null
  let linkCache: { key: string; out: { from: string; to: string; kind: 'read' | 'wrote' }[] } | null = null
  let citeCache: { key: string; works: cites.Work[]; out: ReturnType<typeof cites.citations> } | null = null
  let gitCache: { key: string; repos: gitx.Repo[]; calls: gitx.CommitCall[] } | null = null
  const gitInfo = () => {
    const g = currentGraph()
    if (gitCache?.key !== graphKey) {
      const trees = store.treeIds().map(id => get(id).tree)
      gitCache = { key: graphKey, repos: gitx.repos(trees, g), calls: gitx.commitCalls(trees, g) }
    }
    return gitCache
  }
  const knownRepo = (r: string | null) => {
    if (!r || !gitInfo().repos.some(x => x.root === r)) throw new Error('not a repository any session worked in')
    return r
  }
  // a conversation spread over several files (resumes, forks, a moved project) reads as one tree
  const conv = (id: string) => currentGraph().conversation(id) ?? get(id).tree
  /** The chat a tree is part of; the tree one of its nodes is kept in (what is written about it goes there). */
  const groupOf = (id: string) => currentGraph().trees.find(t => t.id === id || t.merged.includes(id))?.id ?? id
  const homeOf = (id: string, node: string) => (store.hasTree(id) && get(id).tree.nodes.has(node) ? id : conv(id).home?.get(node) ?? id)
  const json = (res: ServerResponse, body: unknown, status = 200, headers: Record<string, string> = {}) => {
    const s = JSON.stringify(body)
    // big answers (the graph, a long path) compressed: about 8× smaller
    const gz = s.length > 16_000 && /\bgzip\b/.test(String(res.req?.headers['accept-encoding'] ?? ''))
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(gz ? { 'content-encoding': 'gzip', vary: 'accept-encoding' } : {}), ...headers })
    res.end(gz ? gzipSync(s, { level: 4 }) : s)
  }

  // ---- what changed, told to open pages (one server-sent event stream each) ---------------------
  // every append to the store marks its tree; a quarter second after the last, the pages are told
  // { v, trees }, and re-read what they show of those trees
  const listeners = new Set<ServerResponse>()
  let version = 0, flushT: NodeJS.Timeout | undefined
  let about: Record<string, unknown> | undefined          // (versions: read once)
  const dirty = new Set<string>()
  // the same, kept a while, for pages that check by asking (/api/changes) besides listening: a message
  // the stream lost (a sleeping laptop, a proxy) is found by the next check. `boot` names this start
  const boot = randomUUID().slice(0, 8), log: { v: number; trees: string[] }[] = []
  store.onChange(id => {
    dirty.add(id)
    if (!flushT) flushT = setTimeout(() => {
      flushT = undefined
      version++
      const msg = `data: ${JSON.stringify({ v: version, boot, trees: [...dirty] })}\n\n`
      log.push({ v: version, trees: [...dirty] }); if (log.length > 400) log.shift()
      dirty.clear()
      for (const r of listeners) r.write(msg)
    }, 80)
  })
  setInterval(() => { for (const r of listeners) r.write(': ping\n\n') }, 25_000).unref()

  /** The folder a turn worked in: its node's, the nearest one above it on the path, or its conversation's. */
  // (after a shell command that changed folder, `cd`: where it left the shell; `at`: where the node itself ran)
  const cwdAt = (tid: string, tree: Tree, node: string, at = false): string | undefined => {
    const here = (x: Node | undefined) => (x?.meta?.[at && x.id === node ? 'cwd' : 'cwd_after'] ?? x?.meta?.cwd) as string | undefined
    const c = here(tree.nodes.get(node)) ?? here(path(tree, node).findLast(x => x.meta?.cwd))
      ?? currentGraph().trees.find(t => t.id === tid || t.merged.includes(tid))?.cwd
    return c && moved.where(c)
  }

  const drafts = new agent.Drafts(store.home)
  // a workspace's note files (.prompt-tree/notes/) and the store kept the same, the files winning: what
  // was changed there by hand is read back first, then everything is written out again
  const syncNotes = (root: string): { changed: boolean; notes: number } => {
    const inside = (g: ReturnType<typeof currentGraph>) => {
      const cwd = new Map(g.trees.map(t => [t.id, t.cwd]))
      return (group: string) => { const c = cwd.get(group); return !!c && (c === root || c.startsWith(root + '/')) }
    }
    const g0 = currentGraph()
    const treeOf = (t: { tree: string; group: string; first: string }) => [t.tree, t.group].find(id => store.hasTree(id) && get(id).tree.nodes.has(t.first))
    const turn = (id: string) => currentGraph().turns.find(x => x.id === id)
    const setSticky = (id: string, set: Record<string, unknown>) => {
      const t = turn(id), tree = t && treeOf(t)
      if (!t?.sticky || !tree) return
      store.append(tree, [{ e: 'meta', id: t.first, ts: new Date().toISOString(), set: { sticky: { ...t.sticky, ...set } } }])
      get(tree)
    }
    const changed = workspace.readBackNotes(root, g0, inside(g0), {
      dismiss: id => setSticky(id, { dismissed: true }),
      rewrite: (id, prompt) => {
        const t = turn(id), tree = t && treeOf(t)
        const n = tree ? get(tree).tree.nodes.get(t!.first) : undefined
        if (!n || n.actor?.agent !== 'editor') return
        const i = n.content.findIndex(x => x.t === 'text')
        if (i >= 0 && (n.content[i] as { md: string }).md.trim() === prompt.trim()) return   // (a file from before `synced:`: no change)
        const content = i >= 0 ? n.content.map((x, k) => (k === i ? { t: 'text' as const, md: prompt } : x)) : [...n.content, { t: 'text' as const, md: prompt }]
        store.append(tree!, [{ e: 'meta', id: n.id, ts: new Date().toISOString(), set: { content } }])
        get(tree!)
      },
      create: (onId, quote, text) => {
        const on = turn(onId), tree = on && [on.tree, on.group].find(id => store.hasTree(id) && get(id).tree.nodes.has(on.last))
        if (!on || !tree) return undefined
        const ts = new Date().toISOString()
        const node: Node = { id: ulid(ts), parents: [on.last], ts, kind: 'message', role: 'user', actor: { provider: 'user', agent: 'editor' },
          content: [{ t: 'text', md: stickyPrompt(quote, text) }], source: { adapter: 'prompt-tree', uri: 'editor' } }
        store.append(tree, [{ e: 'node', node }])
        get(tree)
        const made = currentGraph().turnAt(tree, node.id)
        if (!made) return undefined
        store.append(tree, [{ e: 'meta', id: node.id, ts, set: { sticky: { quote, kind: 'note' } } }])
        get(tree)
        return made
      },
    })
    const g = currentGraph()
    return { changed, notes: workspace.mirrorNotes(root, g, inside(g), conv) }
  }
  const externals = new edit.ExternalEdits(store.home)
  // a session being written by a run: import it and say which turn it now ends at
  // a session this app started (a new chat, a question, a continuation) is the user's, though Claude
  // Code files it as headless (`claude -p`): marked so, it is shown as their chat, not hidden as an agent's
  const ownSession = (file: string) => {
    const id = claudeCode.treeIdFor(file)
    if (store.hasTree(id) && !get(id).tree.meta.started_here) { store.append(id, [{ e: 'meta', id, ts: new Date().toISOString(), set: { started_here: true } }]); get(id) }
  }
  // a chat started here gets a title as Claude Code gives its own sessions (headless ones get none): once
  // it has a reply, unless it has one (Claude Code's, or the user's)
  const titling = new Set<string>()
  const titleChat = (id: string) => {
    if (titling.has(id) || !store.hasTree(id) || !agent.claudeAvailable()) return
    const t = get(id).tree
    if (t.meta.title_by || t.meta.doc) return
    if (t.info.adapter === 'claude-code' && t.meta.title && t.meta.title !== t.info.title) return   // Claude Code titled it
    const ns = [...t.nodes.values()].filter(n => !n.meta?.sidechain).sort((a, b) => (a.ts < b.ts ? -1 : 1))
    const text = (n?: Node) => (n?.content ?? []).map(c => (c.t === 'text' ? c.md : '')).join('\n').trim()
    const sp = splitSeed(text(ns.find(n => n.role === 'user' && text(n)))), q = sp.seed ? `${sp.prompt}\n\n(asked about this, given above it:)\n${sp.seed.slice(0, 800)}` : sp.prompt, a = text(ns.find(n => n.role === 'assistant' && text(n)))
    if (!q || !a || sp.ref) return                       // (a session that takes part in another chat has that chat's title)
    titling.add(id)
    agent.aiTitle(q, a).then(title => {
      if (title && store.hasTree(id)) { store.append(id, [{ e: 'meta', id, ts: new Date().toISOString(), set: { title, title_by: 'ai' } }]); get(id) }
    }).finally(() => titling.delete(id))
  }
  const titleWhenDone = (run: agent.Run, id: (doneTurn?: string) => string | undefined) => run.listeners.add(line => {
    if (!line.startsWith('{"type":"pt_done"')) return
    let turn: string | undefined
    try { turn = JSON.parse(line).turn } catch { /* none */ }
    const t = id(turn); if (t) titleChat(t)
  })
  // ones started here before this, without a title yet
  setTimeout(() => { for (const t of store.treeIds()) { const m = get(t).tree.meta; if (m.started_here && !m.title_by) titleChat(t) } }, 5000).unref()
  // agents' sessions (Claude Code, Codex; once any were imported here): each file whose time changed,
  // every 5 s, so a chat running elsewhere (a terminal, the desktop app) shows its new turns
  const files = syncer(store)
  // and the workspace folders a page showed in the last 10 minutes: an edit made elsewhere (an editor,
  // an agent) to a markdown file or a script shows here within seconds
  const roots = new Map<string, number>()
  const watchRoot = (r: string) => { if (r && r !== homedir() && r !== '/' && existsSync(r)) roots.set(r, Date.now()) }
  const sweep = () => {
    gemini.knowDirs(currentGraph().trees.map(t => t.cwd ?? ''))     // (Gemini names a session's folder only by its hash)
    files.sessions()
    for (const [r, at] of roots) { if (Date.now() - at > 600_000) roots.delete(r); else files.folder(r) }
  }
  setTimeout(sweep, 2000).unref()
  setInterval(sweep, 5000).unref()
  files.watchSessions()
  const sync = (file: string) => {
    claudeCode.importClaudeCode(store, file)
    ownSession(file)
    const id = claudeCode.treeIdFor(file)
    let last: { id: string; ts: string } | undefined
    for (const n of get(id).tree.nodes.values()) if (!n.meta?.sidechain && (!last || n.ts >= last.ts)) last = n
    return last ? currentGraph().turnAt(id, last.id) ?? undefined : undefined
  }
  // Codex and Gemini (their own CLIs): read their session file in; the turn it now ends at
  const syncCli = (seeded?: { tree: string; node: string }, cwd?: string) => (cli: clis.Cli, file: string) => {
    const r = cli === 'codex' ? codex.importCodex(store, file) : gemini.importGemini(store, file, cwd)
    if (!r.tree) return undefined
    const t = get(r.tree).tree
    if (seeded && !t.meta.seeded_from) { store.append(r.tree, [{ e: 'meta', id: r.tree, ts: new Date().toISOString(), set: { seeded_from: seeded } }]); get(r.tree) }
    let last: Node | undefined
    for (const n of t.nodes.values()) if (!last || n.ts >= last.ts) last = n
    return last ? currentGraph().turnAt(r.tree, last.id) ?? undefined : undefined
  }
  // turns begun before this server started (it was stopped while they ran: they kept going, detached):
  // followed again from their output files, so pages see them, their sessions sync, and they end here
  /** The folder a chat's agent works in (for its permission settings): at its node, or as given. */
  const permCwd = (tree: unknown, node: unknown, cwd: unknown): string => {
    const t = String(tree ?? ''), n = String(node ?? '')
    let c = String(cwd ?? '')
    if (t && store.hasTree(t)) {
      // the node's folder, or (a node of a chat merged into this one, say) the chat's
      try { c = (n ? cwdAt(t, conv(t), n) : undefined) ?? c } catch { /* not on this tree */ }
      c ||= currentGraph().trees.find(x => x.id === t || x.merged.includes(t))?.cwd ?? ''
    }
    if (!c || !existsSync(c)) throw new Error('no folder for this chat')
    return c
  }
  /** A new chat's run, labelled with its chat once that exists (its session first read in), so a page
   *  opened or reloaded mid-turn finds it and follows it (the run's text as it comes), as for a send. */
  const labelWhenKnown = (run: agent.Run, base: { prompt: string; model: string; started: string }, treeOf: () => string | undefined) => {
    if (run.info?.tree) return
    run.info = { tree: '', node: '', prompt: base.prompt, model: base.model, started: base.started }
    const iv = setInterval(() => {
      if (run.done) return clearInterval(iv)
      const t = treeOf()
      if (!t || !store.hasTree(t)) return
      clearInterval(iv)
      run.info = { ...run.info!, tree: t }
      detach.annotate(run.id, { info: run.info })
    }, 1000)
    iv.unref()
  }
  const reattach = () => {
    for (const rec of detach.unfinished()) {
      if (agent.runs.has(rec.id)) continue
      const run = agent.newRun(rec.file ?? '', rec.id)
      if (rec.info) run.info = rec.info
      run.emit(JSON.stringify({ type: 'pt_start', reattached: true }))    // (as its first start did: pages count events)
      const proc = detach.follow(rec)
      if (rec.kind === 'claude') {
        let file = rec.file
        agent.followClaude(run, proc, () => {
          if (!file && rec.sessionId) {
            file = agent.sessionFile(rec.sessionId, rec.cwd)
            if (file) {
              run.file = file
              claudeCode.importClaudeCode(store, file); ownSession(file)
              const id = claudeCode.treeIdFor(file)
              if (rec.seeded && !get(id).tree.meta.seeded_from) { store.append(id, [{ e: 'meta', id, ts: new Date().toISOString(), set: { seeded_from: rec.seeded } }]); get(id) }
            }
          }
          return file
        }, sync)
        if (rec.title) titleWhenDone(run, () => run.file ? claudeCode.treeIdFor(run.file) : undefined)
        if (rec.info && !rec.info.tree) labelWhenKnown(run, rec.info, () => run.file ? claudeCode.treeIdFor(run.file) : undefined)
      } else {
        clis.followCli(run, proc, { sync: syncCli(rec.seeded, rec.cwd) })
        if (rec.title) titleWhenDone(run, turn => turn?.split('/')[0])
        if (rec.info && !rec.info.tree) labelWhenKnown(run, rec.info, () => run.tree)
      }
      console.log(`prompt-tree: following a turn begun before this start (${rec.kind}${rec.info ? `: ${rec.info.prompt.slice(0, 50)}` : ''})`)
    }
  }
  const body = (req: import('node:http').IncomingMessage) => new Promise<any>((ok, bad) => {
    let s = ''
    req.setEncoding('utf8')
    req.on('data', d => { s += d; if (s.length > 4 << 20) { bad(new Error('too large')); req.destroy() } })
    req.on('end', () => { try { ok(JSON.parse(s || '{}')) } catch (e) { bad(e) } })
  })

  /** Stops a run: its own way (a queued send), else its agent's process (what it wrote so far stays in
   *  its session, read in as the run ends); questions it was waiting on are answered "no". */
  const stopRun = (r: agent.Run) => {
    for (const q of perms.questions(r.id)) perms.answer(q.id, { behavior: 'deny', message: 'Stopped in prompt-tree.' })
    if (r.stop) return r.stop()
    if (r.proc) return r.proc.kill()
    throw new Error('this kind of turn cannot be stopped')
  }
  /** The permission mode chosen in the prompt bar (perms.ts MODES), if any. */
  const permMode = (b: any): string | undefined => (typeof b.perm === 'string' && /^[a-zA-Z_-]{2,24}$/.test(b.perm) ? b.perm : undefined)
  /** Characters of the chat a model is handed at most: about 60% of its context window. */
  const budget = (model: string) => {
    const cli = clis.cliOf(model), w = cli ? clis.cliModels(cli).find(m => m.id === model)?.context : undefined
    return Math.round((w ?? agent.CLAUDE_CONTEXT) * 4 * 0.6)
  }
  /** The first prompt of a new session that goes on from `n`: a document's text, or the chat so far (from
   *  its latest compaction). `joined`: the session is part of that chat (its prompt says which node it
   *  follows); a question about a document is a chat of its own. */
  const seedFor = (tree: Tree, n: Node, text: string, model: string): { text: string; joined: boolean } => {
    const d = docSeed(tree, n, text)
    if (d) return { text: d, joined: false }
    const joined = sourceOf(tree.info.adapter)?.kind !== 'doc' && !tree.meta.doc
    return { text: seedPrompt(transcript(path(tree, n.id), budget(model)), text, undefined, joined ? n.id : undefined), joined }
  }
  /** Starts the turn a send asks for (an agent's, a model's, a note, a command): its run's id. */
  const startSend = (b: any): string => {
    const eff = typeof b.effort === 'string' && /^[a-z]{2,12}$/.test(b.effort) ? b.effort : undefined
            const tree = conv(String(b.tree))
            const n = tree.nodes.get(String(b.node)), home = homeOf(String(b.tree), String(b.node))
            // a bare model name from another agent's turn ("gpt-6-astra" on a Codex reply) is that agent's
            const ag = n?.actor?.agent, bare = String(b.model ?? '')
            if ((ag === 'codex' || ag === 'gemini') && bare && !clis.cliOf(bare) && !agent.CLAUDE_MODELS.some(m => m.id === bare) && !modes.isMode(bare)
              && !anthropic.isAnthropic(bare) && !local.isLocal(bare)) b.model = `${ag}/${bare}`
            const api = anthropic.isAnthropic(String(b.model))
            if (modes.isMode(String(b.model))) {              // the editor (a note) or the shell (a command run here)
              if (!n) throw new Error('that turn is not in the store')
              // a note after a part of a file edited here (a markdown section, a script's scope): into the file
              const fp = filePart(n)
              if ((b.model === modes.EDITOR || b.model === modes.EDITOR_PLAIN) && fp?.src.insert) {
                const text = String(b.text ?? '')
                if (!text.trim()) throw new Error('empty note')
                const added = files.insert(home, n, text, fp.src, fp.file)
                get(home)
                const run = agent.newRun('')
                run.finish({ code: 0, turn: added ? currentGraph().turnAt(String(b.tree), added.id) : undefined })
                return run.id
              }
              const r = { store, tree: home, shell: groupOf(String(b.tree)), anchor: n.id, text: String(b.text ?? ''), plain: b.model === modes.EDITOR_PLAIN, cwd: cwdAt(String(b.tree), tree, n.id),
                turnOf: (t: string, id: string) => { get(t); return currentGraph().turnAt(t, id) } }
              return (b.model === modes.SHELL ? modes.startShell(r) : modes.startNote(r)).id
            }
            if (api || local.isLocal(String(b.model))) {      // a local model or an API: replay the path, write the reply here
              if (!n) throw new Error('that turn is not in the store')
              const run = (api ? anthropic.startAnthropicRun : local.startLocalRun)({ effort: eff, store, tree: home, conv: tree, anchor: n.id, text: String(b.text ?? ''), model: String(b.model),
                turnOf: (t, id) => { get(t); return currentGraph().turnAt(t, id) } })
              return run.id
            }
            const cli = clis.cliOf(String(b.model))
            if (cli) {                                         // Codex or Gemini: their chat continued at its end, else a session of their own
              if (!n) throw new Error('that turn is not in the store')
              const tid = String(b.tree), cwd = cwdAt(tid, tree, n.id), text = String(b.text ?? '')
              if (!text.trim()) throw new Error('empty prompt')
              // its session in this chat, where it has one that ends on the way here: it goes on, told what it missed
              const at = pickUp(ancestry(tree, n.id), x => x.source?.adapter === cli)
              const t = get(homeOf(tid, at?.at.id ?? n.id)).tree
              const below = (id: string): boolean => (t.children.get(id) ?? []).some(k => { const x = t.nodes.get(k)!; return x.source?.adapter === cli && (x.role !== 'system' || below(k)) })
              const atEnd = !!at && !at.stale && !below(at.at.id) && (cli === 'codex' || !b.branch)
              const own = cli === 'codex' ? (t.meta.codex as { session?: string } | undefined)?.session : (t.meta.gemini as { session?: string } | undefined)?.session
              const cont = !!own && atEnd && t.info.adapter === cli && (cli === 'codex' || clis.geminiCan().resume)
              const seed = cont ? undefined : seedFor(tree, n, text, String(b.model)), alone = !!seed && !seed.joined
              // a Codex process left on this session (from before a restart, or the machine slept): one gone
              // quiet for minutes is stopped; one still working is waited for
              if (cont && cli === 'codex' && own && !clis.active.has(own)) {
                let pids: string[] = []
                try { pids = execFileSync('pgrep', ['-f', `codex exec.*${own}`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean) } catch { /* none */ }
                const open = (t.meta.codex as { open?: string } | undefined)?.open, quiet = open ? Date.now() - Date.parse(open) : Infinity
                if (pids.length && quiet < 120_000) throw new Error('Codex is still working on this chat in another run: its turn shows here as it is written. Send again when it ends.')
                for (const pid of pids) try { process.kill(Number(pid)) } catch { /* gone */ }
              }
              const run = clis.startCliRun({ cli, model: String(b.model), effort: eff, perm: permMode(b), cwd, text: cont ? catchUp(n.id, at!.since, at!.updates, text, budget(String(b.model))) : seed!.text,
                ...(cont ? { session: own, fork: !!b.branch } : {}), rec: alone ? { seeded: { tree: tid, node: n.id }, title: true } : {} }, { sync: syncCli(alone ? { tree: tid, node: n.id } : undefined, cwd) })
              if (alone) titleWhenDone(run, turn => turn?.split('/')[0])
              return run.id
            }
            if (!n) throw new Error('that turn is not in the store')
            if (!String(b.text ?? '').trim()) throw new Error('empty prompt')
            // Claude Code's session in this chat goes on, told what it missed; else a new one, given the chat so far
            const was = pickUp(ancestry(tree, n.id), x => x.source?.adapter === 'claude-code' && !!x.source.uri && !!x.source.anchor && !x.meta?.sidechain)
            const at = was && !was.stale && existsSync(was.at.source!.uri!) ? was : null
            if (!at) {
              if (n.source?.adapter === 'claude-code' && !was?.stale) throw new Error('that turn has no Claude Code session file to resume')
              const tid = String(b.tree), cwd = cwdAt(tid, tree, n.id), seed = seedFor(tree, n, String(b.text ?? ''), String(b.model ?? ''))
              const run = agent.startSeededRun({ prompt: seed.text, cwd, model: String(b.model ?? ''), render: !!b.render, effort: eff, perm: permMode(b), rec: seed.joined ? {} : { seeded: { tree: tid, node: n.id } } }, sync, file => {
                claudeCode.importClaudeCode(store, file); ownSession(file)
                const id = claudeCode.treeIdFor(file)
                if (!seed.joined && !get(id).tree.meta.seeded_from) { store.append(id, [{ e: 'meta', id, ts: new Date().toISOString(), set: { seeded_from: { tree: tid, node: n.id } } }]); get(id) }
              })
              return run.id
            }
            const run = agent.startRun({ effort: eff, perm: permMode(b), file: at.at.source!.uri!, anchor: at.at.source!.anchor!, cwd: at.at.meta?.cwd as string | undefined,
              text: catchUp(n.id, at.since, at.updates, String(b.text ?? ''), budget(String(b.model ?? ''))), model: String(b.model ?? ''), branch: !!b.branch, render: !!b.render }, sync)
            return run.id
            }

  const access = auth(store.home, port)
  detach.setRunsDir(join(store.home, 'runs'))
  agent.setPermServer(join(store.home, 'auth', 'server.json'))
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const p = url.pathname
    if (access.gate(req, res, url)) return             // not signed in (or the sign-in itself): see auth.ts
    // writes only from this UI: JSON (a cross-site form can't send it without a preflight we never
    // answer) from this origin, addressed to this machine by name (a rebound DNS name pointing a site
    // at 127.0.0.1 would pass the origin check, but not this)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin, host = req.headers.host ?? ''
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host) || !String(req.headers['content-type']).startsWith('application/json')
          || (origin && origin !== `http://${host}`))
        return json(res, { error: 'forbidden' }, 403)
      ;(async () => {
        try {
          const b = await body(req)
          const eff = typeof b.effort === 'string' && /^[a-z]{2,12}$/.test(b.effort) ? b.effort : undefined   // the effort chosen beside the model
          if (p === '/api/send' && req.method === 'POST') {
            const info = { tree: String(b.tree), node: String(b.node), prompt: String(b.text ?? ''), model: String(b.model ?? ''), started: new Date().toISOString() }
            const label = (id: string, inf: typeof info) => { const r = agent.runs.get(id); if (r && !r.info) { r.info = inf; detach.annotate(id, { info: inf }) } }
            // a turn still running from the same place (the same chat's end): this one waits for it, then
            // goes on from the turn it wrote. (A branch from there, an ask note or a fork, is not in its way.)
            const note = (m: string) => m === modes.EDITOR || m === modes.EDITOR_PLAIN
            const busy = note(info.model) || b.branch ? undefined : [...agent.runs.values()].find(r => !r.done && r.info?.tree === info.tree && r.info.node === info.node && !note(r.info.model))
            if (busy) {
              const q = agent.newRun(''); q.info = info
              q.emit(JSON.stringify({ type: 'pt_queued' }))
              q.stop = () => { busy.listeners.delete(go); q.finish({ code: null, error: 'stopped before it started' }) }
              const go = (line: string) => {
                let e: any; try { e = JSON.parse(line) } catch { return }
                if (e?.type !== 'pt_done') return
                busy.listeners.delete(go)
                const t = e.turn ? currentGraph().turns.find(x => x.id === e.turn) : undefined
                const nb = t ? { ...b, tree: t.tree, node: t.last } : b
                try {
                  const id = startSend(nb), r = agent.runs.get(id)
                  label(id, { ...info, tree: String(nb.tree), node: String(nb.node) }); q.info = undefined
                  if (!r) return q.finish({ code: 1, error: 'the queued turn did not start' })
                  q.stop = () => stopRun(r)
                  const pipe = (l: string) => { let x: any; try { x = JSON.parse(l) } catch { x = null }
                    if (x?.type === 'pt_done') { r.listeners.delete(pipe); q.finish({ code: x.code ?? 0, turn: x.turn, error: x.error }) } else q.emit(l) }
                  for (const l of r.lines) pipe(l)
                  if (!r.done) r.listeners.add(pipe)
                } catch (err) { q.finish({ code: 1, error: (err as Error).message }) }
              }
              busy.listeners.add(go)
              return json(res, { run: q.id, queued: true })
            }
            const id = startSend(b)
            label(id, info)
            return json(res, { run: id })
          }
          if (p === '/api/new' && req.method === 'POST') {      // a new chat in a folder: an agent, a model, a note or a command
            const model = String(b.model ?? ''), text = String(b.text ?? '')
            const from = b.from && typeof b.from === 'object' ? b.from as { tree: string; node: string } : undefined   // a copy of a node: where it was
            const cwd = String(b.cwd ?? '') || (from && store.hasTree(from.tree) ? cwdAt(from.tree, get(from.tree).tree, from.node) : '') || homedir()
            if (!existsSync(cwd)) throw new Error(`no folder ${cwd}`)
            const content = model === modes.EDITOR && Array.isArray(b.content) && b.content.length ? b.content as Node['content'] : undefined
            if (!text.trim() && !content) throw new Error('empty prompt')
            const turnOf = (t: string, id: string) => { get(t); return currentGraph().turnAt(t, id) }
            if (clis.cliOf(model)) {                          // Codex or Gemini: a new session of theirs there
              const base = { tree: '', node: '', prompt: text, model, started: new Date().toISOString() }
              const run = clis.startCliRun({ cli: clis.cliOf(model)!, model, cwd, text, effort: eff, perm: permMode(b), rec: { title: true, info: base } }, { sync: syncCli(undefined, cwd) })
              titleWhenDone(run, turn => turn?.split('/')[0])
              labelWhenKnown(run, base, () => run.tree)
              return json(res, { run: run.id })
            }
            if (!modes.isMode(model) && !anthropic.isAnthropic(model) && !local.isLocal(model)) {   // Claude Code: a new session there
              const base = { tree: '', node: '', prompt: text, model, started: new Date().toISOString() }
              const run = agent.startSeededRun({ prompt: text, cwd, model, render: !!b.render, effort: eff, perm: permMode(b), rec: { title: true, info: base } }, sync, file => { claudeCode.importClaudeCode(store, file); ownSession(file) })
              titleWhenDone(run, () => run.file ? claudeCode.treeIdFor(run.file) : undefined)
              labelWhenKnown(run, base, () => run.file ? claudeCode.treeIdFor(run.file) : undefined)
              return json(res, { run: run.id })
            }
            const ts = new Date().toISOString(), tid = `pt_${ulid(ts)}`
            store.append(tid, [{ e: 'tree', tree: { id: tid, adapter: 'prompt-tree', created: ts } }, { e: 'meta', id: tid, ts, set: { cwd, ...(b.doc ? { doc: true } : {}) } }])
            const r = { store, tree: tid, text, content, cwd, turnOf, plain: model === modes.EDITOR_PLAIN }
            const run = modes.isMode(model) ? (model === modes.SHELL ? modes.startShell(r) : modes.startNote(r))
              : (anthropic.isAnthropic(model) ? anthropic.startAnthropicRun : local.startLocalRun)({ ...r, conv: get(tid).tree, model, effort: eff })
            if (!modes.isMode(model)) { store.append(tid, [{ e: 'meta', id: tid, ts, set: { started_here: true } }]); titleWhenDone(run, () => tid) }
            return json(res, { run: run.id })
          }
          if (p === '/api/stop' && req.method === 'POST') {         // the page's Stop: a running turn ends where it is
            const r = agent.runs.get(String(b.run ?? ''))
            if (!r) throw new Error('that turn is no longer running here')
            if (!r.done) stopRun(r)
            return json(res, { ok: true })
          }
          // ---- permissions: an agent's question, its answer, and each agent's settings for a project ----
          if (p === '/api/perm/ask' && req.method === 'POST') {    // from permmcp.ts / codexbridge.ts: shown in the chat
            const id = String(b.id ?? ''), run = agent.runs.get(String(b.run ?? ''))
            if (!id) throw new Error('no id')
            const ag = (['claude', 'codex', 'gemini'].includes(String(b.agent)) ? b.agent : 'claude') as perms.PermAgent
            perms.ask({ id, run: String(b.run ?? ''), agent: ag, tool: String(b.tool ?? ''), input: b.input ?? {}, kind: b.kind ? String(b.kind) : undefined,
              cwd: run?.proc?.rec.cwd ?? String(b.cwd ?? ''), asked: new Date().toISOString() },
              q => run?.emit(JSON.stringify({ type: 'pt_permission', id: q.id, agent: q.agent, tool: q.tool, input: q.input, kind: q.kind, rule: q.agent === 'claude' ? perms.ruleFor(q.tool, q.input) : null })))
            return json(res, { id })
          }
          if (p === '/api/perm/answer' && req.method === 'POST') {
            const behavior = b.behavior === 'allow' ? 'allow' : 'deny'
            const q = perms.answer(String(b.id ?? ''), { behavior, always: !!b.always, message: b.message ? String(b.message) : undefined })
            if (!q) throw new Error('that question was already answered, or its turn ended')
            agent.runs.get(q.run)?.emit(JSON.stringify({ type: 'pt_permission_done', id: q.id, behavior, always: !!b.always }))
            return json(res, { ok: true })
          }
          if ((p === '/api/perm/config' || p === '/api/perm/suggest') && req.method === 'POST') {
            const ag = String(b.agent) as perms.PermAgent
            if (!['claude', 'codex', 'gemini'].includes(ag)) throw new Error('which agent?')
            const cwd = permCwd(b.tree, b.node, b.cwd)
            return json(res, p === '/api/perm/suggest' ? perms.applySuggestion(ag, cwd) : perms.write(ag, cwd, String(b.text ?? '')))
          }
          if (p === '/api/doc' && req.method === 'POST') {      // a PDF's pages (their text, read by the browser) become a document tree
            const file = resolve(String(b.path ?? ''))
            if (!/\.pdf$/i.test(file) || !existsSync(file)) throw new Error(`no PDF at ${file}`)
            const texts = Array.isArray(b.pages) ? b.pages.map((x: unknown) => String(x ?? '')) : []
            if (!texts.length || texts.length > 5000) throw new Error('give the pages\' text')
            const ars = Array.isArray(b.ars) ? b.ars.map((x: unknown) => Number(x) || 0) : undefined
            const r = docs.importDoc(store, file, texts, b.title ? String(b.title) : undefined, ars)
            return json(res, r)
          }
          if (p === '/api/doclayout' && req.method === 'POST') { // pages' layouts, found by the browser: kept for next time
            const file = resolve(String(b.path ?? ''))
            if (!/\.pdf$/i.test(file) || !existsSync(file)) throw new Error(`no PDF at ${file}`)
            if (!b.pages || typeof b.pages !== 'object') throw new Error('give the pages')
            docs.writeLayout(store.home, file, Number(b.v) || 0, b.pages)
            return json(res, { ok: true })
          }
          if (p === '/api/workspace' && req.method === 'POST') {  // a workspace's canvas, kept in its .prompt-tree/ (and its notes copied there)
            const root = resolve(String(b.root ?? ''))
            if (!b.root || !existsSync(root) || !statSync(root).isDirectory()) throw new Error(`no folder at ${root}`)
            workspace.writeWorkspace(root, b)
            return json(res, { ok: true, ...syncNotes(root) })
          }
          if (p === '/api/item' && req.method === 'POST') {     // the list's ⋯ menu: on a file (path) or a chat (tree)
            const op = String(b.op ?? ''), now = new Date().toISOString()
            const gt = b.tree ? currentGraph().trees.find(t => t.id === String(b.tree)) : undefined
            if (b.tree && !gt) throw new Error('no such chat')
            const members = gt ? [gt.id, ...gt.merged].filter(id => store.hasTree(id)).map(id => get(id).tree) : []
            const docPath = members.map(t => (t.meta.doc as { path?: string } | undefined)?.path).find(Boolean)
            const file = b.path ? resolve(String(b.path)) : docPath
            const forget = (ids: string[]) => { for (const id of ids) store.append(id, [{ e: 'meta', id, ts: now, set: { removed: true } }]) }
            const treesAt = (f: string) => store.treeIds().filter(id => { const m = get(id).tree.meta.doc as { path?: string } | undefined; return m?.path === f })
            if (op === 'trash' && b.fork) {               // a fork (a branch of the chat, from this turn): only it
              const g = currentGraph(), t = g.turns.find(x => x.id === String(b.fork)), all = g.conversation(gt?.id ?? '')
              if (!gt || !all || t?.group !== gt.id || !g.turns.some(x => x.id === t.parent && x.group === gt.id)) throw new Error('no such fork')
              const ids = branchOf(g.turns.filter(x => x.group === gt.id), t.id)
              const inFork = (n: string) => ids.has(g.turnAt(gt.id, n) ?? '')
              // a session with nothing of its own outside the fork goes to the Trash; one that also holds
              // another line (or is the chat's original) stays as it is, the fork only marked deleted
              const files = items.forkSessions(members, inFork), fs = items.chatFiles(files)
              store.append(gt.id, [{ e: 'meta', id: gt.id, ts: now, set: { [`gone:${t.first}`]: now } }]); get(gt.id)
              for (const f of fs) items.trash(f)
              forget(files.map(x => x.info.id))
              return json(res, { ok: true, trashed: fs })
            }
            if (op === 'trash') {
              if (file) { items.trash(file); forget(treesAt(file)); return json(res, { ok: true, trashed: [file] }) }
              const fs = items.chatFiles(members)
              for (const f of fs) items.trash(f)
              forget(members.map(t => t.info.id))
              return json(res, { ok: true, trashed: fs })
            }
            if (op === 'rename') {
              if (!file) throw new Error('a chat is renamed by its title')
              const to = items.renameFile(file, String(b.name ?? ''))
              forget(treesAt(file))
              files.file(to)
              return json(res, { ok: true, path: to })
            }
            if (op === 'duplicate') {
              if (!file) throw new Error('a chat is forked in the chat')
              const to = items.duplicate(file)
              files.file(to)
              return json(res, { ok: true, path: to })
            }
            if (op === 'archive') {
              if (!gt) throw new Error('only chats are archived')
              const on = b.on !== false
              for (const t of members) store.append(t.info.id, [{ e: 'meta', id: t.info.id, ts: now, set: { archived: on ? true : null } }])
              return json(res, { ok: true })
            }
            if (op === 'open') {
              const how = String(b.how ?? '')
              const primary = members[0]
              const at = how === 'agent' ? undefined : file ?? (primary?.info.uri && isAbsolute(primary.info.uri) ? primary.info.uri : undefined)
              return json(res, { ok: true, did: items.openIn(how, { path: at, tree: primary, cwd: gt?.cwd }) })
            }
            throw new Error(`unknown op ${op}`)
          }
          if (p === '/api/forkname' && req.method === 'POST') { // a fork (a branch of a chat) renamed in the side lists
            const t = currentGraph().turns.find(x => x.id === String(b.turn ?? ''))
            if (!t || !store.hasTree(t.tree)) throw new Error('no such fork')
            const title = String(b.title ?? '').trim().slice(0, 200)
            store.append(t.tree, [{ e: 'meta', id: t.tree, ts: new Date().toISOString(), set: { [`title:${t.first}`]: title || null } }]); get(t.tree)
            return json(res, { ok: true })
          }
          if (p === '/api/title' && req.method === 'POST') {    // a chat or document renamed
            const id = String(b.tree ?? ''), title = String(b.title ?? '').trim().slice(0, 200)
            if (!store.hasTree(id)) throw new Error('no such chat')
            if (!title) throw new Error('empty title')
            store.append(id, [{ e: 'meta', id, ts: new Date().toISOString(), set: { title, title_by: 'user' } }]); get(id)
            return json(res, { ok: true })
          }
          if (p === '/api/reveal' && req.method === 'POST') {   // a chat's or document's file shown in the system's file manager
            const t = get(String(b.tree)).tree
            const u = t.info.uri ?? '', uri = isAbsolute(u) && existsSync(u) ? u : null
            const cwd = typeof t.meta.cwd === 'string' && existsSync(t.meta.cwd) ? t.meta.cwd : null
            const f = uri ?? cwd
            if (!f) throw new Error('it has no file or folder here')
            const [cmd, args] = process.platform === 'darwin' ? ['open', uri ? ['-R', f] : [f]]
              : process.platform === 'win32' ? ['explorer', uri ? [`/select,${f}`] : [f]] : ['xdg-open', [uri ? dirname(f) : f]]
            spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore' }).unref()
            return json(res, { ok: true, path: f })
          }
          if (p === '/api/notes/sync' && req.method === 'POST') {   // the note files read back (edited, deleted, added by hand), then written out
            const root = resolve(String(b.root ?? ''))
            if (!b.root || !existsSync(join(root, workspace.DIR))) return json(res, { changed: false })
            return json(res, syncNotes(root))
          }
          if (p === '/api/thumb' && req.method === 'POST') {     // a page's thumbnail, drawn by the browser: kept for next time
            const file = resolve(String(b.path ?? ''))
            if (!/\.pdf$/i.test(file) || !existsSync(file)) throw new Error(`no PDF at ${file}`)
            const jpeg = Buffer.from(String(b.jpeg ?? ''), 'base64')
            if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('give a JPEG')
            docs.writeThumb(store.home, file, Number(b.page) | 0, Number(b.w) | 0, jpeg)
            return json(res, { ok: true })
          }
          if (p === '/api/eqlatex' && req.method === 'POST') {  // an equation on a PDF page, as LaTeX (MinerU, local)
            const file = resolve(String(b.path ?? ''))
            if (!/\.pdf$/i.test(file) || !existsSync(file)) throw new Error(`no PDF at ${file}`)
            const box = (Array.isArray(b.box) ? b.box.map(Number) : []) as [number, number, number, number]
            if (box.length !== 4 || box.some(n => !isFinite(n))) throw new Error('give the equation\'s box')
            const eq = eqocr.match(await eqocr.pageEquations(store.home, file, Math.max(1, Number(b.page) | 0)), box)
            return json(res, eq ? { latex: eq.latex } : { error: 'MinerU found no equation there' }, eq ? 200 : 404)
          }
          if (p === '/api/pagemd' && req.method === 'POST') {   // a PDF page as markdown with LaTeX (MinerU, local): its card's copy
            const file = resolve(String(b.path ?? ''))
            if (!/\.pdf$/i.test(file) || !existsSync(file)) throw new Error(`no PDF at ${file}`)
            return json(res, { md: (await eqocr.readPage(store.home, file, Math.max(1, Number(b.page) | 0))).md })
          }
          if (p === '/api/mkdir' && req.method === 'POST') {    // a new folder (and its parents) for a new chat
            const q = String(b.path ?? '').trim()
            if (!q) throw new Error('no folder given')
            const dir = resolve(isAbsolute(q) ? q : join(homedir(), q.replace(/^~\/?/, '')))
            mkdirSync(dir, { recursive: true })
            return json(res, { path: dir })
          }
          if (p === '/api/sticky' && req.method === 'POST') {   // mark a turn as a sticky note (§3.1), or dismiss one
            const t = currentGraph().turns.find(x => x.id === String(b.turn))
            if (!t) throw new Error('no such turn')
            const was = t.sticky
            const quote = typeof b.quote === 'string' ? b.quote.slice(0, 4000) : was?.quote
            if (!quote) throw new Error('a sticky note needs its quote')
            // the store tree the turn's nodes are in (a branch's own session file, not the conversation's first)
            const tree = [t.tree, t.group].find(id => get(id).tree.nodes.has(t.first))
            if (!tree) throw new Error('the turn is not in its tree')
            store.append(tree, [{ e: 'meta', id: t.first, ts: new Date().toISOString(),
              set: { sticky: { quote, ...(b.kind === 'note' || (!b.kind && was?.kind === 'note') ? { kind: 'note' } : {}), ...(b.dismissed ?? was?.dismissed ? { dismissed: true } : {}) } } }])
            return json(res, { ok: true })
          }
          if (p === '/api/edit' && req.method === 'POST') {    // an element's source edited: a sibling node (§2.4)
            const tid = homeOf(String(b.tree), String(b.node)), n = get(tid).tree.nodes.get(String(b.node))
            if (!n) throw new Error('that message is not in the store')
            const e = edit.editedNode(n, { block: Number(b.block), from: String(b.from ?? ''), to: String(b.to ?? ''), run: b.run })
            store.append(tid, [{ e: 'node', node: e }])
            get(tid)
            return json(res, { node: e.id, turn: currentGraph().turnAt(tid, e.id) })
          }
          // what the user wrote (a note, a command, something pasted) is theirs to rewrite or delete in place;
          // an agent's turn is only ever copied (/api/edit)
          const mine = (n: Node) => n.actor?.agent === 'editor' || n.actor?.agent === 'shell' || !!n.meta?.ref
          if (p === '/api/connections/test' && req.method === 'POST') return json(res, await conns.test(String(b.id)))
          if (p === '/api/connections/import' && req.method === 'POST') {   // an agent's sessions, all read in now (then kept up to date)
            if (process.env.PT_NO_IMPORT) throw new Error('importing is off for this store (PT_NO_IMPORT)')
            const src = sourceOf(String(b.id))
            if (!src?.files) throw new Error('nothing to import for that')
            let n = 0
            for (const f of src.files()) if (files.file(f, src, true)) n++
            return json(res, { imported: n })
          }
          if (p === '/api/rewrite' && req.method === 'POST') {   // a note or a command rewritten (a command runs again)
            const tid = homeOf(String(b.tree), String(b.node)), n = get(tid).tree.nodes.get(String(b.node))
            if (!n) throw new Error('that node is not in the store')
            if (!mine(n)) throw new Error('only notes and commands are rewritten in place')
            const fp = filePart(n)
            if (fp) {                                     // a part of a file (a markdown section, a script's scope): the file first
              const text = typeof b.from === 'string' && b.from !== fp.text ? fp.text.replace(String(b.from), String(b.to ?? '')) : String(b.to ?? '')
              files.write(n, text)
              get(tid)
              return json(res, { ok: true })
            }
            const to = String(b.to ?? '')
            if (!to.trim() && typeof b.from !== 'string') throw new Error('empty')
            let content = n.content, set: Record<string, unknown> = {}
            const code = n.content.findIndex(x => x.t === 'code')
            if (n.actor?.agent === 'shell' && code >= 0) {
              const cwd = cwdAt(tid, get(tid).tree, n.id, true)
              const r = await runIn(groupOf(tid), to, cwd)
              content = n.content.map((x, i) => (i === code && x.t === 'code' ? { ...x, src: to, outputs: [{ t: 'text', md: r.out.slice(-200_000) }] } : x))
              set = { exit: r.code, cwd_after: r.pwd !== cwd ? r.pwd : null }
            } else {
              // the whole text, or (an element of it edited: an equation, a table) the part that was `from`
              const i = typeof b.block === 'number' && n.content[b.block]?.t === 'text' ? b.block : n.content.findIndex(x => x.t === 'text')
              const was = i >= 0 ? (n.content[i] as { md: string }).md : ''
              const from = typeof b.from === 'string' && b.from !== was ? b.from : null
              if (from !== null && !was.includes(from)) throw new Error('that text is not in the note any more')
              const md = from !== null ? was.replace(from, to) : to
              content = i >= 0 ? n.content.map((x, k) => (k === i ? { t: 'text', md } : x)) : [...n.content, { t: 'text', md }]
            }
            store.append(tid, [{ e: 'meta', id: n.id, ts: new Date().toISOString(), set: { ...set, content } }])
            get(tid)
            return json(res, { ok: true })
          }
          if (p === '/api/delete' && req.method === 'POST') {    // deleted (or, `undo`, restored): its children move up to its parent
            const inIt = (id: string) => store.hasTree(id) && store.readEvents(id).events.some(e => e.e === 'node' && e.node.id === String(b.node))
            const gt = b.undo ? currentGraph().trees.find(t => t.id === String(b.tree) || t.merged.includes(String(b.tree))) : undefined
            const tid = (gt && [String(b.tree), gt.id, ...gt.merged].find(inIt)) ?? homeOf(String(b.tree), String(b.node)), n = get(tid).tree.nodes.get(String(b.node))
            if (!b.undo && !n) throw new Error('that node is not in the store')
            if (n && !mine(n)) throw new Error('only notes, commands and pasted nodes are deleted')
            const sec = n ?? (b.undo ? store.readEvents(tid).events.find(e => e.e === 'node' && e.node.id === String(b.node)) as { node: Node } | undefined : undefined)?.node
            const fp = filePart(sec)
            if (fp) {                                     // a part of a file: taken out of it (or, undone, put back after the part before)
              if (b.undo) {
                const parent = sec!.parents[0] ? get(tid).tree.nodes.get(sec!.parents[0]) : undefined
                fp.src.insert?.(fp.file, parent?.source?.anchor ?? null, fp.text)
                files.file(fp.file, fp.src, true)
              } else files.write(sec!, null)
              get(tid)
              return json(res, { ok: true })
            }
            store.append(tid, [{ e: 'meta', id: String(b.node), ts: new Date().toISOString(), set: { deleted: b.undo ? null : true } }])
            get(tid)
            return json(res, { ok: true })
          }
          if (p === '/api/insert' && req.method === 'POST') {    // a note (typed, or pasted: a copy of a node, linked to it) after a node,
            const tid = homeOf(String(b.tree), String(b.after)), t = get(tid).tree             // before `before` (its child, which moves under the new node), or a branch
            const after = t.nodes.get(String(b.after))
            if (!after) throw new Error('that node is not in the store')
            const content = Array.isArray(b.content) ? b.content as Node['content'] : [{ t: 'text' as const, md: String(b.text ?? '') }]
            if (!content.length) throw new Error('empty')
            const fp = filePart(after)
            if (fp?.src.insert && !b.ref && typeof b.text === 'string') {     // between parts of a file: into the file
              const added = files.insert(tid, after, String(b.text), fp.src, fp.file)
              get(tid)
              return json(res, { node: added?.id, turn: added ? currentGraph().turnAt(tid, added.id) : undefined })
            }
            const ref = b.ref && typeof b.ref === 'object' ? b.ref as Record<string, string> : undefined
            const ts = new Date().toISOString()
            const node: Node = { id: ulid(ts), parents: [after.id], ts, kind: 'message', role: 'user', actor: { provider: 'user', agent: 'editor' }, content,
              source: { adapter: 'prompt-tree', uri: 'editor' }, meta: { cwd: cwdAt(tid, t, after.id), ...(ref ? { ref: { tree: ref.tree, node: ref.node, turn: ref.turn } } : {}) } }
            const events: Event[] = [{ e: 'node', node }]
            const before = b.before ? t.nodes.get(String(b.before)) : undefined
            if (before && before.parents.includes(after.id)) events.push({ e: 'meta', id: before.id, ts, set: { parents: before.parents.map(x => (x === after.id ? node.id : x)) } })
            store.append(tid, events)
            // before a prompt handed to an agent with what came before it (thread.ts): it follows the new node now (forest.ts)
            if (b.before && !events[1]) {
              const full = conv(tid), x = full.nodes.get(String(b.before)), h = homeOf(tid, String(b.before))
              if (x?.parents.includes(after.id)) { store.append(h, [{ e: 'meta', id: x.id, ts, set: { follows: node.id } }]); get(h) }
            }
            get(tid)
            return json(res, { node: node.id, turn: currentGraph().turnAt(tid, node.id) })
          }
          if (p === '/api/run-code' && req.method === 'POST') {
            const t = b.tree && store.hasTree(String(b.tree)) ? get(String(b.tree)).tree : undefined   // run where the session worked
            const n = t?.nodes.get(String(b.node))
            const cwd = (n?.meta?.cwd as string | undefined) ?? (t?.meta.cc as { cwd?: string } | undefined)?.cwd
            const r = await edit.runCode(String(b.lang ?? ''), String(b.src ?? ''), cwd)
            return json(res, { ...r, cwd })
          }
          if (p === '/api/external' && req.method === 'POST') return json(res, { id: externals.open(String(b.text ?? ''), String(b.kind ?? ''), b.lang) })
          if (p === '/api/drafts' && req.method === 'PUT') return json(res, drafts.put(b))
          if (p === '/api/drafts' && req.method === 'DELETE') { drafts.remove(String(b.key)); return json(res, { ok: true }) }
          json(res, { error: 'not found' }, 404)
        } catch (e) { json(res, { error: (e as Error).message }, 400) }
      })()
      return
    }
    try {
      if (p === '/api/connections') {
        const ids = store.treeIds(), count = (pre: string) => ids.filter(i => i.startsWith(pre)).length
        conns.connections({ 'claude-code': count('cc_'), codex: count('cx_'), gemini: count('gm_') }).then(list => json(res, { connections: list }), e => json(res, { error: String(e) }, 500)); return }
      if (p === '/api/agents') {
        local.discover().then(ls => json(res, { agents: [{ id: 'claude-code', name: 'Claude Code', available: agent.claudeAvailable(), models: agent.CLAUDE_MODELS },
          ...(['codex', 'gemini'] as const).map(c => ({ id: c, name: c === 'codex' ? 'Codex' : 'Gemini', available: onPath(c), models: clis.cliModels(c), ...(onPath(c) ? {} : { hint: 'not installed' }) })),
          anthropic.agentInfo(), ...ls] }))
        return
      }
      if (p === '/api/drafts') return json(res, drafts.list())
      const xm = p.match(/^\/api\/external\/([\w-]+)$/)
      if (xm) return json(res, externals.read(xm[1]))
      if (p === '/api/docs') {                       // the PDFs under a folder (the documents view)
        const q = url.searchParams.get('root') || homedir()
        const changed = files.folder(resolve(q))                 // and its markdown and scripts, read here
        watchRoot(resolve(q))
        return json(res, { docs: docs.listDocs(store, resolve(q)), changed })
      }
      if (p === '/api/usage') {                      // a chat's context and tokens, and its agent's plan limits (where reported)
        let id = String(url.searchParams.get('tree') ?? '')
        if (!store.hasTree(id)) return json(res, {})
        // a chat several agents take part in: the session at (or last before) the end shown
        const nid = url.searchParams.get('node')
        if (nid) id = homeOf(id, nid)
        return json(res, usageOf(get(id).tree, { codex: codex.defaultDir() }))
      }
      if (p === '/api/live') {                       // runs going now, and what each answers: a page (re)opened follows them
        return json(res, { runs: [...agent.runs.values()].filter(r => !r.done && r.info).map(r => ({ id: r.id, ...r.info })) })
      }
      if (p === '/api/activity') {                   // which chats have a turn going: one run here, or one written elsewhere now
        const running = new Set<string>()
        for (const r of agent.runs.values()) {
          if (r.done) continue
          if (r.info?.tree) { running.add(r.info.tree); running.add(groupOf(r.info.tree)) }
          if (r.file) running.add(claudeCode.treeIdFor(r.file))
        }
        // an agent working in a terminal (or a turn from before a restart), by what its session says
        // (only the chats asked about: those a page shows)
        const now = Date.now(), ask = String(url.searchParams.get('trees') ?? '').split(',').filter(Boolean).slice(0, 400)
        const gts = new Map(currentGraph().trees.map(t => [t.id, t]))
        for (const gid of ask) for (const id of [gid, ...(gts.get(gid)?.merged ?? [])]) {
          if (running.has(gid) || !/^(cc|cx|gm)_/.test(id) || !store.hasTree(id)) continue
          const t = get(id).tree, f = t.info.uri
          let m = 0
          try { if (f) m = statSync(f).mtimeMs } catch { continue }
          if (now - m > 600_000) continue
          // Codex marks a turn begun and not ended; the others: the newest entry isn't a finished reply
          // (a prompt, a tool call or its result: the agent is still on it), written in the last 2 minutes
          if (id.startsWith('cx_')) { if ((t.meta.codex as { open?: string } | undefined)?.open) running.add(gid); continue }
          if (now - m > 120_000) continue
          let last: Node | undefined
          for (const n of t.nodes.values()) if (!n.meta?.sidechain && (!last || n.ts >= last.ts)) last = n
          const done = last?.role === 'assistant' && !last.content.some(b => b.t === 'tool_use' || b.t === 'tool_result')
          if (last && !done) running.add(gid)
        }
        return json(res, { running: [...running] }, 200, { 'cache-control': 'no-store' })
      }
      if (p === '/api/codexstate') {                 // a Codex chat's last turn: finished, still running, or stopped mid-way
        const id = String(url.searchParams.get('tree') ?? '')
        if (!/^cx_[0-9a-f-]+$/.test(id) || !store.hasTree(id)) return json(res, {})
        const cm = store.load(id).meta.codex as { session?: string; open?: string } | undefined
        if (!cm?.open || !cm.session) return json(res, {})
        // its process: one this server runs, or any `codex exec … <session>` (a run from before a restart)
        const pids = () => { try { return execFileSync('pgrep', ['-f', `codex exec.*${cm.session}`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean) } catch { return [] } }
        const quiet = Date.now() - Date.parse(cm.open)
        // asked to resume one that is stuck (alive, but silent for minutes: its connection died while the
        // computer slept): it is stopped first, so two never write the session at once
        if (url.searchParams.get('stop') && quiet > 120_000) for (const pid of pids()) try { process.kill(Number(pid)) } catch { /* gone */ }
        const alive = clis.active.has(cm.session) || pids().length > 0
        const running = quiet < 45_000 || (alive && quiet < 300_000)
        const file = store.load(id).info.uri
        return json(res, { open: cm.open, running, stuck: alive && quiet >= 300_000, ...(running && file ? { doing: codex.codexDoing(file) } : {}) })
      }
      if (p === '/api/openfile') {                   // a file a message links to: read in as a document; the part at its line
        let raw = decodeURIComponent(url.searchParams.get('path') ?? '').replace(/^file:\/\//, '')
        let line = Number(url.searchParams.get('line')) || 0
        const m = raw.match(/^(.*?)(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/)
        if (m && !existsSync(raw)) { raw = m[1]; line ||= Number(m[2] ?? m[3]) }
        const file = resolve(raw.replace(/^~(?=\/)/, homedir()))
        if (!existsSync(file)) return json(res, { error: `no file ${file}` }, 404)
        if (statSync(file).isDirectory()) return json(res, { dir: file })
        if (/\.pdf$/i.test(file)) return json(res, { pdf: file })
        const src = sourceForFile(file)
        if (!src?.treeIdFor || src.kind !== 'doc') return json(res, { other: file })
        files.file(file, src, true)
        if (src.adapter === markdown.ADAPTER && !store.hasTree(src.treeIdFor(file))) markdown.importMarkdown(store, file, { plain: true })   // not a notebook: its headings
        watchRoot(dirname(file))
        const tid = src.treeIdFor(file)
        if (!store.hasTree(tid)) return json(res, { other: file })
        // the part holding the line: the file's parts in order, counting their lines
        const t = get(tid).tree, order: Node[] = []
        for (let n: Node | undefined = t.nodes.get(t.roots[0]); n; n = t.nodes.get((t.children.get(n.id) ?? [])[0])) order.push(n)
        // each part's first line, found where its text is in the file (in order): the last one starting at or before the line
        let at = order[0]
        if (line) {
          const text = readFileSync(file, 'utf8')
          let from = 0
          for (const n of order) {
            const b = n.content.find(x => x.t === 'code' || x.t === 'text') as { src?: string; md?: string } | undefined
            const head = (b?.src ?? b?.md ?? '').trim().split('\n')[0]
            const i = head ? text.indexOf(head, from) : -1
            if (i < 0) continue
            if (text.slice(0, i).split('\n').length > line) break
            at = n; from = i + head.length
          }
        }
        return json(res, { tree: tid, turn: at ? currentGraph().turnAt(tid, at.id) : null, node: at?.id, line })
      }
      if (p === '/api/doclayout') {                  // the layouts kept for a PDF's pages
        const file = resolve(url.searchParams.get('path') ?? '')
        if (!/\.pdf$/i.test(file) || !existsSync(file)) return json(res, { pages: {} })
        return json(res, { pages: docs.readLayout(store.home, file, Number(url.searchParams.get('v')) || 0) })
      }
      if (p === '/api/workspace') {                  // a workspace's kept canvas (null: none yet)
        const root = resolve(url.searchParams.get('root') ?? '')
        if (url.searchParams.get('root')) watchRoot(root)
        return json(res, { ws: url.searchParams.get('root') ? workspace.readWorkspace(root) : null })
      }
      if (p === '/api/thumb') {                      // a page's thumbnail, drawn here (thumbs.ts); 501: nothing here draws, the browser does
        const file = resolve(url.searchParams.get('path') ?? '')
        if (!/\.pdf$/i.test(file) || !existsSync(file)) { res.writeHead(404); return void res.end() }
        let gone = false
        res.on('close', () => { if (!res.writableEnded) gone = true })
        return void thumbs.thumb(store.home, file, Number(url.searchParams.get('page')) | 0 || 1, Number(url.searchParams.get('w')) | 0 || 400, () => gone).then(f => {
          if (gone) return
          res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' })
          res.end(readFileSync(f))
        }, (e: Error) => { if (!gone) { res.writeHead(e.message === 'no renderer' ? 501 : 404); res.end() } })
      }
      if (p === '/api/zotero') return json(res, { storage: docs.zoteroStorage() })   // its PDFs, as a documents root
      if (p === '/api/pdf') {                        // a PDF's bytes, for the browser to draw (PDFs only)
        const file = resolve(url.searchParams.get('path') ?? '')
        if (!/\.pdf$/i.test(file) || !existsSync(file) || !statSync(file).isFile()) return json(res, { error: 'not a PDF' }, 404)
        res.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'private, max-age=60' })
        return void res.end(readFileSync(file))
      }
      if (p === '/api/dirs') {                       // the folder picker: a folder's subfolders (names only)
        const q = url.searchParams.get('path') || homedir()
        const dir = resolve(isAbsolute(q) ? q : join(homedir(), q.replace(/^~\/?/, '')))
        let dirs: string[] = [], ents: import('node:fs').Dirent[] = []
        try { ents = readdirSync(dir, { withFileTypes: true }).filter(d => !d.name.startsWith('.')); dirs = ents.filter(d => d.isDirectory()).map(d => d.name).sort((a, b) => a.localeCompare(b)) }
        catch (e) { return json(res, { error: `cannot read ${dir}: ${(e as NodeJS.ErrnoException).code ?? e}` }, 400) }
        // with files=1 (the file browser), its files too, each with the tree it opens as (PDFs, notebooks)
        const listing = url.searchParams.get('files') ? ents.filter(d => d.isFile()).map(d => {
          const f = join(dir, d.name)
          const changed = files.file(f)                                 // markdown, a script: read now, so it opens
          if (changed) get(changed)
          const tree = sourceForFile(f)?.treeIdFor?.(f)
          let st: { size: number; mtime: Date } | undefined
          try { st = statSync(f) } catch { /* gone */ }
          return { name: d.name, size: st?.size ?? 0, mtime: st?.mtime.toISOString() ?? '', ...(tree && store.hasTree(tree) ? { tree } : {}) }
        }).sort((a, b) => a.name.localeCompare(b.name)) : undefined
        return json(res, { path: dir, parent: dirname(dir) === dir ? null : dirname(dir), home: homedir(), dirs, ...(listing ? { files: listing } : {}) })
      }
      const rm = p.match(/^\/api\/run\/([\w-]+)$/)
      if (rm) {                                       // a run's events (server-sent), from the start
        const run = agent.getRun(rm[1])
        if (!run) return json(res, { error: 'no such run' }, 404)
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
        const send = (l: string) => res.write(`data: ${l}\n\n`)
        run.lines.forEach(send)
        if (run.done) return res.end()
        const f = (l: string) => { send(l); if (run.done) { run.listeners.delete(f); res.end() } }
        run.listeners.add(f)
        req.on('close', () => run.listeners.delete(f))
        return
      }
      if (p === '/api/complete') {                   // the shell field's Tab: completions where the command would run
        const tid = url.searchParams.get('tree') ?? '', nid = url.searchParams.get('node') ?? ''
        const cwd = tid && store.hasTree(tid) && nid ? cwdAt(tid, conv(tid), nid) : url.searchParams.get('cwd') ?? undefined
        complete(url.searchParams.get('line') ?? '', cwd).then(r => json(res, r), e => json(res, { error: String(e) }, 500))
        return
      }
      if (p === '/api/shellprompt') {                // the shell field's prompt: the chat's shell's, where a command would run
        const tid = url.searchParams.get('tree') ?? '', nid = url.searchParams.get('node') ?? ''
        const own = !!tid && store.hasTree(tid) && !!nid
        const cwd = own ? cwdAt(tid, conv(tid), nid) : url.searchParams.get('cwd') || undefined
        promptAt(own ? groupOf(tid) : '\0new chats', cwd).then(prompt => json(res, { prompt }), e => json(res, { error: String(e) }, 500))
        return
      }
      if (p === '/api/events') {                     // what changed (see above), as it changes
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
        res.write(`data: ${JSON.stringify({ v: version, boot, trees: [] })}\n\n`)
        listeners.add(res)
        req.on('close', () => listeners.delete(res))
        return
      }
      if (p === '/api/changes') {                    // the trees changed since version `v` of start `boot` ('*': can't say)
        const v = Number(url.searchParams.get('v')), same = url.searchParams.get('boot') === boot
        const all = !same || !Number.isFinite(v) || (v < version && (!log.length || log[0].v > v + 1))
        const trees = all ? ['*'] : [...new Set(log.filter(x => x.v > v).flatMap(x => x.trees))]
        return json(res, { v: version, boot, trees }, 200, { 'cache-control': 'no-store' })
      }
      if (p === '/api/graph') {                      // unchanged since the page last had it: 304
        const g = currentGraph(), tag = `"${createHash('sha1').update(graphKey).digest('hex').slice(0, 16)}"`
        if (req.headers['if-none-match'] === tag) { res.writeHead(304, { etag: tag }); return res.end() }
        return json(res, g, 200, { etag: tag, 'cache-control': 'no-cache' })
      }
      if (p === '/api/git') return json(res, { repos: gitInfo().repos })
      if (p === '/api/links') {                      // which chats read or wrote which documents' files (graph mode's wires)
        if (linkCache?.key !== graphKey) {
          const g = currentGraph(), groupOf = new Map(g.turns.map(t => [t.tree, t.group]))
          for (const t of g.trees) for (const m of t.merged) if (!groupOf.has(m)) groupOf.set(m, t.id)
          const fileOf = new Map<string, string>()      // a document's file → its group
          for (const id of store.treeIds()) {
            const t = get(id).tree, f = (t.meta.doc as { path?: string } | undefined)?.path ?? (sourceForFile(t.info.uri ?? '')?.write ? t.info.uri : undefined)
            if (f && isAbsolute(f)) fileOf.set(resolve(f), groupOf.get(id) ?? id)
          }
          const seen = new Set<string>(), out: { from: string; to: string; kind: 'read' | 'wrote' }[] = []
          for (const id of store.treeIds()) {
            const t = get(id).tree
            if (t.info.adapter !== 'claude-code') continue
            const from = groupOf.get(id) ?? id
            for (const n of t.nodes.values()) for (const b of n.content) {
              if (b.t !== 'tool_use') continue
              const i = b.input as Record<string, unknown> | null
              const f = typeof i?.file_path === 'string' ? i.file_path : typeof i?.notebook_path === 'string' ? i.notebook_path : null
              const to = f && isAbsolute(f) ? fileOf.get(resolve(f)) : undefined
              if (!to || to === from) continue
              const kind = /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(b.name) ? 'wrote' : 'read'
              const k = `${from}>${to}>${kind}`
              if (!seen.has(k)) { seen.add(k); out.push({ from, to, kind }) }
            }
          }
          linkCache = { key: graphKey, out }
        }
        return json(res, linkCache.out)
      }
      if (p === '/api/citations') {                  // which documents cite which (their reference lists)
        const g = currentGraph(), works = cites.zoteroWorks()
        if (citeCache?.key !== graphKey || citeCache.works !== works) citeCache = { key: graphKey, works, out: cites.citations(store.treeIds().map(id => get(id).tree), g, works) }
        return json(res, citeCache.out)
      }
      if (p === '/api/git/log') {
        const root = knownRepo(url.searchParams.get('repo'))
        return json(res, gitx.linkCommits(root, gitx.log(root), gitInfo().calls))
      }
      if (p === '/api/git/show') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'max-age=3600' })
        return res.end(gitx.show(knownRepo(url.searchParams.get('repo')), url.searchParams.get('sha') ?? ''))
      }
      if (p === '/api/search') {                     // exact (FTS5) and semantic (local embeddings), merged
        const q = url.searchParams.get('q') ?? ''
        index ??= new Index(store)
        index.sync()
        emb ??= new Embeddings(index.db)
        const g = currentGraph()
        // exact matches, ranked: in the turn's or chat's title first (the whole query, then every word),
        // then by how closely the best message matches (BM25) and how many of the turn's messages match
        const exact = new Map<string, string>()         // turn → snippet
        const hit = new Map<string, { best: number; n: number }>()
        const within = url.searchParams.get('within') === '1'   // finding in an open chat or document: exact phrase, no "by meaning"
        for (const r of index.search(q, 3000, true, within)) {
          const t = g.turnAt(r.tree, r.id)
          if (!t) continue
          if (!exact.has(t)) exact.set(t, r.snip)
          const h = hit.get(t)
          if (h) { h.n++; h.best = Math.min(h.best, r.rank) } else hit.set(t, { best: r.rank, n: 1 })
        }
        const ql = q.toLowerCase().trim(), qw = ql.split(/\s+/).filter(Boolean)
        const turnById = new Map(g.turns.map(t => [t.id, t])), treeTitle = new Map(g.trees.map(t => [t.id, (t.title ?? '').toLowerCase()]))
        const titleScore = (title: string) => !title ? 0 : title.includes(ql) ? (title === ql ? 60 : title.startsWith(ql) ? 45 : 35)
          : qw.every(w => title.includes(w)) ? 20 : qw.some(w => title.includes(w)) ? 5 : 0
        const score = (id: string) => {
          const t = turnById.get(id), h = hit.get(id)!
          return Math.max(titleScore((t?.title ?? '').toLowerCase()), 0.8 * titleScore(treeTitle.get(t?.group ?? '') ?? '')) - h.best * 2 + Math.log2(1 + h.n) * 3
        }
        const ranked = [...exact.keys()].filter(id => !(turnById.get(id)?.auto && turnById.get(id)?.role === 'system')).map(id => [id, score(id)] as const).sort((a, b) => b[1] - a[1]).map(([id]) => id)
        ;(async () => {
        const m = await embedModel()
        let near: string[] = []
        if (m && !within) {
          emb!.update(m, g.turns.filter(t => !t.auto).map(t => ({ id: t.id, text: `${t.title}\n\n${t.preview}` })))
          // the last word may be half typed: wait for a pause in the typing's words before asking
          if (q.trim().split(/\s+/).length > 1 || q.endsWith(' ')) near = (await emb!.query(m, q).catch(e => { emb!.error = (e as Error).message; return [] })).map(h => h.id)
        }
        const title = new Map(g.turns.map(t => [t.id, t.title]))
        // by meaning only: one of each text (a boilerplate turn repeated across chats would flood the list)
        const seen = new Set<string>()
        near = near.filter(id => exact.has(id) || (!seen.has(title.get(id) ?? '') && !!seen.add(title.get(id) ?? '')))
        const ids = [...ranked, ...near.filter(id => !exact.has(id))].filter(id => title.has(id))   // by meaning only: after every exact match
        return json(res, {
          q, turns: ids.map(id => ({ id, snip: exact.get(id) ?? `≈ ${title.get(id)}`, ...(exact.has(id) ? {} : { near: true }) })),
          semantic: m ? { model: m.id, ...emb!.progress, ...(emb!.error ? { error: emb!.error } : {}) } : null,
        })
        })().catch(e => json(res, { error: (e as Error).message }, 500))
        return
      }
      let w = p.match(/^\/api\/turn\/([^/]+)\/([^/]+)\/([^/]+)$/)      // one turn's nodes: first … last
      if (w) {
        const tree = conv(decodeURIComponent(w[1]))
        const nodes = ancestry(tree, w[3])
        const i = nodes.findIndex(n => n.id === w![2])
        return json(res, nodes.slice(Math.max(0, i)).map(n => ({ ...n, raw: undefined, tree: tree.info.id, ...(tree.home?.get(n.id) && tree.home.get(n.id) !== tree.info.id ? { home: tree.home.get(n.id) } : {}), children: tree.children.get(n.id) ?? [] })))
      }
      w = p.match(/^\/api\/widget\/([^/]+)\/([^/]+)\/(\d+)$/)         // a widget's or an artifact's page, for a sandboxed frame
      if (w) {
        const tree = conv(decodeURIComponent(w[1]))
        const b = tree.nodes.get(w[2])?.content[Number(w[3])]
        const pg = b?.t === 'tool_use' ? pageOf(b.name, b.input) : undefined
        let html: string | undefined
        if (pg?.html) html = pg.kind === 'widget' ? widgetPage(pg.html) : pg.html
        else if (pg?.file && /\.html?$/i.test(pg.file)) try { html = readFileSync(pg.file, 'utf8') } catch { /* moved or removed */ }
        if (html === undefined) return json(res, { error: 'no such page' }, 404)
        const csp = "default-src 'none'; script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com\; style-src 'unsafe-inline' https://fonts.googleapis.com\; img-src data: blob:; font-src data: https://fonts.gstatic.com"
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': csp })
        // the policy in the page too: pages show it in a srcdoc frame (no header there)
        const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`
        html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, h => h + meta) : /^\s*<!doctype[^>]*>/i.test(html) ? html.replace(/^\s*<!doctype[^>]*>/i, d => d + meta) : meta + html
        // its height, told to the page holding the frame (which sizes it, or shows a long one as a link)
        return res.end(html + `<script>(() => { const tell = () => parent.postMessage({ ptWidgetH: Math.max(document.documentElement.scrollHeight, document.body ? document.body.getBoundingClientRect().bottom + 12 : 0) }, '*')
addEventListener('load', tell); new ResizeObserver(tell).observe(document.documentElement) })()</script>`)
      }
      if (p === '/api/perm/wait') {                  // permmcp.ts / codexbridge.ts: the answer (held up to 25 s)
        perms.wait(String(url.searchParams.get('id') ?? '')).then(d => json(res, d === 'missing' ? { missing: true } : d ? { decision: d } : { pending: true }))
        return
      }
      if (p === '/api/perm/open') return json(res, { questions: perms.questions(url.searchParams.get('run') ?? undefined) })
      if (p === '/api/perm/config') {                // an agent's permission settings for the project a chat is in
        const ag = String(url.searchParams.get('agent')) as perms.PermAgent
        if (!['claude', 'codex', 'gemini'].includes(ag)) return json(res, { error: 'which agent?' }, 400)
        return json(res, perms.read(ag, permCwd(url.searchParams.get('tree'), url.searchParams.get('node'), url.searchParams.get('cwd'))))
      }
      if (p === '/api/about') {                      // for a bug report: versions and counts, nothing of the user's
        about ??= (() => {
          const ver = (bin: string, args = ['--version']) => { try { return execFileSync(bin, args, { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0].slice(0, 80) } catch { return 'not found' } }
          const repo = fileURLToPath(new URL('../../../', import.meta.url))
          const git = (a: string[]) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' } }
          return {
            commit: git(['rev-parse', '--short', 'HEAD']) || 'unknown', dirty: !!git(['status', '--porcelain', '--untracked-files=no']),
            node: process.version, os: `${process.platform} ${osRelease()} ${process.arch}`,
            claude: ver(process.env.PT_CLAUDE ?? 'claude'), codex: ver('codex'), gemini: ver('gemini'),
          }
        })()
        const kinds: Record<string, number> = {}
        for (const id of store.treeIds()) { const k = get(id).tree.info?.adapter ?? 'other'; kinds[String(k)] = (kinds[String(k)] ?? 0) + 1 }
        return json(res, { ...about, uptime_min: Math.round(process.uptime() / 60), trees: kinds, runs_here: agent.runs.size, detached_running: detach.running().length })
      }
      if (p === '/api/visuals') {                    // the widgets and artifacts a conversation made, newest first
        const id = String(url.searchParams.get('tree') ?? '')
        if (!store.hasTree(id)) return json(res, { pages: [] })
        const tree = conv(id), out: { tree: string; node: string; i: number; kind: string; title: string; ts: string; url?: string; file?: string }[] = []
        const results = new Map<string, string>()
        for (const n of tree.nodes.values()) for (const b of n.content) if (b.t === 'tool_result') results.set(b.for, JSON.stringify(b.content))
        for (const n of tree.nodes.values()) n.content.forEach((b, i) => {
          if (b.t !== 'tool_use') return
          const pg = pageOf(b.name, b.input)
          if (!pg || (!pg.html && !pg.file)) return
          const link = results.get(b.id)?.match(/https:\/\/claude\.ai\/[^\s"\\)]+/)?.[0]
          out.push({ tree: id, node: n.id, i, kind: pg.kind, title: pg.title, ts: n.ts, ...(link ? { url: link } : {}), ...(pg.file ? { file: pg.file } : {}) })
        })
        out.sort((x, y) => (x.ts < y.ts ? 1 : -1))
        return json(res, { pages: out })
      }
      let m = p.match(/^\/api\/path\/([^/]+)\/([^/]+)$/)
      if (m) {
        const tree = conv(decodeURIComponent(m[1]))
        const nodes = ancestry(tree, m[2])
        if (url.searchParams.get('down')) {          // and on down the main line (the child with most below it), to a leaf
          const size = sizes(tree)
          const seen = new Set(nodes.map(n => n.id))
          for (let kids = tree.children.get(m[2]) ?? []; kids.length; ) {
            const k = kids.reduce((a, b) => ((size.get(b) ?? 0) > (size.get(a) ?? 0) ? b : a))
            if (seen.has(k)) break
            seen.add(k)
            nodes.push(tree.nodes.get(k)!)
            kids = tree.children.get(k) ?? []
          }
        }
        return json(res, nodes.map(n => ({ ...n, raw: undefined, tree: tree.info.id, ...(tree.home?.get(n.id) && tree.home.get(n.id) !== tree.info.id ? { home: tree.home.get(n.id) } : {}), children: tree.children.get(n.id) ?? [] })))
      }
      m = p.match(/^\/api\/blob\/([0-9a-f]{64})$/)
      if (m) {
        const path = store.blobPath(m[1])
        if (!existsSync(path)) return json(res, { error: 'no such blob' }, 404)
        const type = url.searchParams.get('type')
        res.writeHead(200, { 'content-type': type && /^image\/[a-z+.-]+$/.test(type) ? type : 'application/octet-stream', 'cache-control': 'max-age=31536000, immutable' })
        return res.end(readFileSync(path))
      }
      if (p.startsWith('/api/')) return json(res, { error: 'not found' }, 404)

      // the web UI
      if (!existsSync(join(WEB, 'index.html'))) {
        res.writeHead(200, { 'content-type': 'text/plain' })
        return res.end('web UI not built: run `pnpm build` (or `pnpm dev` for the dev server)\n')
      }
      let file = normalize(join(WEB, decodeURIComponent(p)))
      if (!file.startsWith(WEB) || !existsSync(file) || statSync(file).isDirectory()) file = join(WEB, 'index.html')
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
      res.end(readFileSync(file))
    } catch (e) {
      json(res, { error: String((e as Error).message ?? e) }, 500)
    }
  })
  // stopping the server: turns still running say so (those of agents keep going, detached, and are
  // followed again at the next start; a reply from an API or a local model, or a command, stops here)
  let closing = false
  const shutdown = () => {
    if (closing) process.exit(0)
    closing = true
    const live = [...agent.runs.values()].filter(r => !r.done)
    const kept = live.filter(r => r.proc), lost = live.filter(r => !r.proc)
    const what = (r: agent.Run) => (r.info ? `${r.info.model}: ${r.info.prompt.replace(/\s+/g, ' ').slice(0, 60)}` : r.id)
    if (kept.length) {
      console.warn(`\nprompt-tree: ${kept.length} agent ${kept.length === 1 ? 'turn is' : 'turns are'} still running. They keep going and keep writing their sessions;`)
      console.warn('  the next `pt serve` follows them again:')
      for (const r of kept) console.warn(`  · ${what(r)}`)
    }
    if (lost.length) {
      console.warn(`\nprompt-tree: ${lost.length} ${lost.length === 1 ? 'reply stops' : 'replies stop'} now (run by this server, not an agent's own process):`)
      for (const r of lost) console.warn(`  · ${what(r)}`)
    }
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  server.listen(port, '127.0.0.1', () => {
    reattach()
    console.log(`prompt-tree: open ${access.url}`)
    console.log(`  (the token is needed once per browser; it is also in ${store.home}/auth/server.json)`)
    // compactions an older import left cut off from the conversation before them: re-link them
    setTimeout(() => {
      try { const f = claudeCode.repairCompactions(store); if (f.length) console.log(`prompt-tree: re-linked compactions and API errors in ${f.length} sessions`) }
      catch (e) { console.error('prompt-tree: compaction repair failed:', (e as Error).message) }
    }, 0)
  })
  return server
}

/** A widget's code in a page with the theme variables widgets expect. */
function widgetPage(code: string): string {
  const svg = /^\s*<svg/i.test(code)
  return `<!doctype html><meta charset="utf-8"><style>
:root { --color-text-primary:#1d1d1f; --color-text-secondary:#6e6e73; --color-text-tertiary:#8a8a8e; --color-background-primary:#fff;
  --color-background-secondary:#f6f5f2; --color-background-tertiary:#efede8; --color-border-primary:#d9d6cf; --color-border-secondary:#e6e3dc;
  --color-border-tertiary:#eeece6; --font-sans:-apple-system,system-ui,sans-serif; --font-mono:ui-monospace,Menlo,monospace;
  --border-radius-md:8px; --border-radius-lg:12px; color: var(--color-text-primary); font: 14px/1.45 var(--font-sans); }
body { margin: 12px; background: transparent; } ${svg ? 'svg { width: 100%; height: auto; }' : ''}
</style>${code}`
}

const sizeCache = new WeakMap<Tree, Map<string, number>>()
/** Nodes at or below each node (iteratively: chains run to thousands). */
function sizes(tree: Tree): Map<string, number> {
  let m = sizeCache.get(tree)
  if (m) return m
  m = new Map()
  const stack: [string, boolean][] = tree.roots.map(r => [r, false])
  while (stack.length) {
    const [id, done] = stack.pop()!
    if (done) { m.set(id, 1 + (tree.children.get(id) ?? []).reduce((s, k) => s + (m!.get(k) ?? 0), 0)); continue }
    if (m.has(id)) continue
    m.set(id, 0)
    stack.push([id, true])
    for (const k of tree.children.get(id) ?? []) if (!m.has(k)) stack.push([k, false])
  }
  sizeCache.set(tree, m)
  return m
}

/** A question about a document (a PDF, a notebook): the whole document is the context, page by page (or
 *  section by section), with the page the question was asked on; null for a conversation. */
function docSeed(tree: Tree, n: Node, prompt: string): string | null {
  const doc = tree.meta.doc as { path?: string; notebook?: boolean } | undefined
  if (!doc?.path) return null
  const text = (x: Node) => x.content.map(b => (b.t === 'text' ? b.md : '')).join('\n').trim()
  const pageOf = (x: Node) => (x.content.find(b => b.t === 'page') as { page?: number } | undefined)?.page
  const all = [...tree.nodes.values()].filter(x => x.source?.adapter === tree.info.adapter || pageOf(x))
    .sort((a, b) => (pageOf(a) ?? 0) - (pageOf(b) ?? 0) || (a.ts < b.ts ? -1 : 1))
  let body = all.map(x => (doc.notebook ? text(x) : `--- page ${pageOf(x)} ---\n${text(x)}`)).join('\n\n')
  if (body.length > 400_000) body = body.slice(0, 400_000) + '\n[… the rest of the document is left out]'
  const at = pageOf(n)
  const pages = doc.notebook ? 0 : all.filter(x => pageOf(x)).length
  const intro = `The ${doc.notebook ? 'notebook' : 'document'} "${String(tree.meta.title ?? '').replace(/\n/g, ' ')}" (${doc.path}${pages ? `, ${pages} pages` : ''}), which the user is reading${at ? `; the question is about page ${at}` : ''}. Its text follows${doc.notebook ? '' : ' (extracted from the PDF; you can also read the file itself)'}.`
  return seedPrompt(body, prompt, intro)
}
