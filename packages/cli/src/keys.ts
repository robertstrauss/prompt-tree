// API keys for cloud providers (SPEC §2.2): from the environment, or from prompt-tree's own item in
// the macOS keychain (service "prompt-tree", account = the provider), which the user adds:
//   security add-generic-password -s prompt-tree -a anthropic -w
// Only those items are ever read: never Claude Code's own credentials (SPEC: subscriptions are used
// only through the unmodified `claude` binary).
import { execFileSync } from 'node:child_process'

const cache = new Map<string, { at: number; v: string | undefined }>()

/** The key for `provider`: env `envVar`, else the keychain item (cached for a minute). */
export function apiKey(provider: string, envVar: string): string | undefined {
  if (process.env[envVar]) return process.env[envVar]
  if (process.platform !== 'darwin' || process.env.PT_NO_KEYCHAIN) return undefined
  const c = cache.get(provider)
  if (c && Date.now() - c.at < 60_000) return c.v
  let v: string | undefined
  try { v = execFileSync('security', ['find-generic-password', '-s', 'prompt-tree', '-a', provider, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim() || undefined }
  catch { v = undefined }
  cache.set(provider, { at: Date.now(), v })
  return v
}
