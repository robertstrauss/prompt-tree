// Permissions: an agent's questions (may it run this command, edit that file?) answered in the page, and
// each agent's own permission settings for a project, shown, suggested and edited there.
//  - Claude Code asks through permmcp.ts (its --permission-prompt-tool); Codex through its app server's
//    approval requests (codexbridge.ts). Both post the question here and wait for the answer.
//  - Settings, per project (the git root of a chat's folder, or the folder):
//      Claude Code  <root>/.claude/settings.local.json   (its own file: permissions.allow / deny / ask,
//                   additionalDirectories, defaultMode)
//      Codex        <root>/.prompt-tree/codex.json        (prompt-tree's: sandbox, approvalPolicy, config
//                   overrides, given to its app server for each turn)
//      Gemini       <root>/.gemini/settings.json          (its own workspace settings)
//    A turn starts the agent anew, so a change applies from the next message.
// Credentials stay out of reach: the suggestions deny reading each CLI's credential files, and "always
// allow" never writes a rule for them.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export type PermAgent = 'claude' | 'codex' | 'gemini'
export interface Question { id: string; run: string; agent: PermAgent; tool: string; input: unknown; cwd: string; asked: string; kind?: string }
export interface Decision { behavior: 'allow' | 'deny'; message?: string; always?: boolean }

// ---- questions ----------------------------------------------------------------------------------------
const open = new Map<string, Question>()
const answered = new Map<string, Decision>()
const waiters = new Map<string, Set<(d: Decision) => void>>()

export function ask(q: Question, tell: (q: Question) => void) {
  if (answered.has(q.id) || open.has(q.id)) return
  open.set(q.id, q)
  tell(q)
}
/** The answer, once given (null after `ms` without one; 'missing': never asked here, as after a restart). */
export function wait(id: string, ms = 25_000): Promise<Decision | null | 'missing'> {
  const d = answered.get(id)
  if (d) return Promise.resolve(d)
  if (!open.has(id)) return Promise.resolve('missing')
  return new Promise(res => {
    const f = (x: Decision) => { clearTimeout(t); res(x) }
    const t = setTimeout(() => { waiters.get(id)?.delete(f); res(null) }, ms)
    if (!waiters.has(id)) waiters.set(id, new Set())
    waiters.get(id)!.add(f)
  })
}
export function answer(id: string, d: Decision): Question | undefined {
  const q = open.get(id)
  if (!q) return undefined
  open.delete(id); answered.set(id, d)
  if (answered.size > 500) answered.delete(answered.keys().next().value!)
  for (const f of waiters.get(id) ?? []) f(d)
  waiters.delete(id)
  if (d.behavior === 'allow' && d.always) { try { remember(q) } catch { /* the rule is a convenience */ } }
  return q
}
export const questions = (run?: string) => [...open.values()].filter(q => !run || q.run === run)

// ---- where each agent's settings are ----------------------------------------------------------------------
export function projectRoot(cwd: string): string {
  try { return execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || cwd } catch { return cwd }
}
export function settingsFile(agent: PermAgent, root: string): string {
  return agent === 'claude' ? join(root, '.claude', 'settings.local.json') : agent === 'codex' ? join(root, '.prompt-tree', 'codex.json') : join(root, '.gemini', 'settings.json')
}
const readJson = (f: string): any => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return {} } }
const writeJson = (f: string, o: unknown) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(o, null, 2) + '\n') }

/** Codex's settings for a turn in this folder (codexbridge.ts gives them to its app server). */
export function codexSettings(cwd: string): { sandbox?: string; approvalPolicy?: string; config?: Record<string, unknown> } {
  const s = readJson(settingsFile('codex', projectRoot(cwd)))
  return { ...(typeof s.sandbox === 'string' ? { sandbox: s.sandbox } : {}), ...(typeof s.approvalPolicy === 'string' ? { approvalPolicy: s.approvalPolicy } : {}),
    ...(s.config && typeof s.config === 'object' ? { config: s.config } : {}) }
}

// ---- suggestions ------------------------------------------------------------------------------------------
const CREDS = ['~/.codex/auth.json', '~/.gemini/oauth_creds.json', '~/.claude/.credentials.json', '~/.ssh/**', '~/.aws/**', '~/.config/gh/**']

/** The project's build and test commands (package.json scripts, a Python project's tests). */
function projectCommands(root: string): string[] {
  const out: string[] = []
  const pkg = readJson(join(root, 'package.json'))
  if (pkg.scripts && typeof pkg.scripts === 'object') {
    const pm = existsSync(join(root, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(root, 'yarn.lock')) ? 'yarn' : existsSync(join(root, 'bun.lockb')) ? 'bun' : 'npm'
    for (const s of ['test', 'build', 'typecheck', 'lint', 'check', 'format']) if (pkg.scripts[s]) out.push(pm === 'npm' && s !== 'test' ? `npm run ${s}` : `${pm} ${s}`)
  }
  if (existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'pytest.ini'))) out.push('pytest:*', 'python -m pytest:*')
  if (existsSync(join(root, 'Cargo.toml'))) out.push('cargo build:*', 'cargo test:*', 'cargo check:*')
  if (existsSync(join(root, 'go.mod'))) out.push('go build:*', 'go test:*', 'go vet:*')
  return out
}

/** What we suggest for a project: work inside it freely, read-only git and search, its own build and
 *  tests; never push, never read credentials or .env files. */
export function suggestion(agent: PermAgent, root: string): Record<string, unknown> {
  if (agent === 'claude') {
    const R = `/${root}`                                         // (`//abs`: an absolute path in a rule)
    return { permissions: {
      allow: [`Read(${R}/**)`, `Edit(${R}/**)`, `Write(${R}/**)`,
        'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git branch:*)',
        'Bash(ls:*)', 'Bash(grep:*)', 'Bash(rg:*)', 'Bash(wc:*)', 'Bash(head:*)', 'Bash(tail:*)',
        ...projectCommands(root).map(c => `Bash(${c.endsWith(":*") ? c : c + ":*"})`)],
      deny: ['Bash(git push:*)', 'Bash(rm -rf:*)', 'Bash(sudo:*)', ...CREDS.map(c => `Read(${c})`), `Read(${R}/**/.env)`, `Read(${R}/**/.env.*)`],
    } }
  }
  if (agent === 'codex') return { sandbox: 'workspace-write', approvalPolicy: 'on-request', config: { 'sandbox_workspace_write.network_access': false } }
  // Gemini: edits approved automatically in the workspace, the rest asked; its own exclusions for pushing
  return { tools: { exclude: ['run_shell_command(git push)', 'run_shell_command(rm -rf)'] } }
}

/** The file with the suggestion merged in (lists joined, nothing already there taken away). */
export function merged(agent: PermAgent, root: string): Record<string, unknown> {
  const cur = readJson(settingsFile(agent, root)), add = suggestion(agent, root)
  const join2 = (a: unknown, b: unknown): unknown => {
    if (Array.isArray(a) || Array.isArray(b)) return [...new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])]
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const o: Record<string, unknown> = { ...(a as object) }
      for (const [k, v] of Object.entries(b as object)) o[k] = k in o ? join2(o[k], v) : v
      return o
    }
    return a ?? b
  }
  return join2(cur, add) as Record<string, unknown>
}

/** A new file's start: the keys each agent reads, empty (as its defaults). */
export const SKELETON: Record<PermAgent, object> = {
  claude: { permissions: { allow: [], ask: [], deny: [], additionalDirectories: [] } },
  codex: { sandbox: 'workspace-write', approvalPolicy: 'on-request', config: {} },
  gemini: { tools: { exclude: [] }, context: { includeDirectories: [] } },
}
export function read(agent: PermAgent, cwd: string) {
  const root = projectRoot(cwd), file = settingsFile(agent, root)
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { /* none yet */ }
  return { agent, root, file: file.replace(homedir(), '~'), exists: !!text, text: text || JSON.stringify(SKELETON[agent], null, 2) + '\n', suggested: JSON.stringify(merged(agent, root), null, 2) + '\n' }
}
/** The file, as edited in the page: JSON (an object), or refused with the parse error. */
export function write(agent: PermAgent, cwd: string, text: string) {
  let o: unknown
  try { o = JSON.parse(text) } catch (e) { throw new Error(`not valid JSON: ${(e as Error).message}`) }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('the settings must be a JSON object')
  if (agent === 'claude') {
    const p = (o as any).permissions
    if (p !== undefined && (typeof p !== 'object' || ['allow', 'deny', 'ask'].some(k => p[k] !== undefined && !Array.isArray(p[k])))) throw new Error('permissions.allow / deny / ask must be lists of rules')
  }
  writeJson(settingsFile(agent, projectRoot(cwd)), o)
  return read(agent, cwd)
}
export function applySuggestion(agent: PermAgent, cwd: string) {
  const root = projectRoot(cwd)
  if (root === homedir() || root === '/') throw new Error('this chat is in your home folder: no suggestions for all of it (edit the settings with the gear instead)')
  writeJson(settingsFile(agent, root), merged(agent, root))
  return read(agent, cwd)
}

// ---- "always allow" ----------------------------------------------------------------------------------------
/** The rule that allows this kind of use again (Claude Code's syntax), or none for what never should be. */
export function ruleFor(tool: string, input: any): string | null {
  const path = typeof input?.file_path === 'string' ? input.file_path : typeof input?.notebook_path === 'string' ? input.notebook_path : typeof input?.path === 'string' ? input.path : ''
  if (path && /(\.codex\/auth\.json|oauth_creds\.json|\.credentials\.json|\/\.ssh\/|\.env(\.|$))/.test(path)) return null
  if (tool === 'Bash') {
    const c = String(input?.command ?? '').trim()
    if (!c || /\bgit\s+push\b|\bsudo\b|rm\s+-rf/.test(c)) return null
    return `Bash(${c})`
  }
  if (['Edit', 'Write', 'MultiEdit', 'Read', 'NotebookEdit'].includes(tool)) return path ? `${tool === 'MultiEdit' ? 'Edit' : tool}(/${path})` : tool
  if (tool === 'WebFetch') { try { return `WebFetch(domain:${new URL(String(input?.url)).hostname})` } catch { return null } }
  return tool
}
function remember(q: Question) {
  if (q.agent !== 'claude') return                               // (Codex: its "for the session" answer)
  const rule = ruleFor(q.tool, q.input)
  // only into a project's own file: not knowing the folder, or a chat in the home folder, writes nothing
  if (!rule || !q.cwd || !existsSync(q.cwd)) return
  const root = projectRoot(q.cwd)
  if (root === homedir() || root === '/') return
  const f = settingsFile('claude', root), s = readJson(f)
  s.permissions ??= {}
  s.permissions.allow = [...new Set([...(s.permissions.allow ?? []), rule])]
  writeJson(f, s)
}
