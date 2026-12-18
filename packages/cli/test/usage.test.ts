import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { usageOf, windowFor } from '../src/usage.ts'

const tree = (adapter: string, uri: string) => ({ info: { id: 't', adapter, uri, created: '' }, nodes: new Map(), meta: {} }) as any

test('Codex usage: context, tokens (cached not counted twice), plan limit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-usage-')), day = join(dir, '2026', '12', '12')
  mkdirSync(day, { recursive: true })
  const f = join(day, 'rollout-x.jsonl')
  writeFileSync(f, [
    { timestamp: '2026-12-12T10:00:00Z', type: 'event_msg', payload: { type: 'token_count', info: {
      total_token_usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 50 },
      last_token_usage: { input_tokens: 400, output_tokens: 20 }, model_context_window: 200000 },
      rate_limits: { primary: { used_percent: 12.5, window_minutes: 300, resets_at: 1797100000 } } } },
  ].map(o => JSON.stringify(o)).join('\n') + '\n')
  const u = usageOf(tree('codex', f), { codex: dir })
  assert.deepEqual(u.context, { used: 420, window: 200000 })
  assert.deepEqual(u.tokens, { input: 400, output: 50, cached: 600 })
  assert.equal(u.limits?.[0].label, '5-hour limit')
  assert.equal(u.limits?.[0].used, 12.5)
})

test('Claude Code usage: the newest reply is the context; a streamed reply counted once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-usage-')), f = join(dir, 's.jsonl')
  const a = (id: string, u: object) => JSON.stringify({ type: 'assistant', message: { id, model: 'claude-opus-5-5', usage: u } })
  writeFileSync(f, [a('m1', { input_tokens: 10, cache_creation_input_tokens: 100, output_tokens: 5 }),
    a('m1', { input_tokens: 10, cache_creation_input_tokens: 100, output_tokens: 7 }),
    a('m2', { input_tokens: 3, cache_read_input_tokens: 110, output_tokens: 9 })].join('\n') + '\n')
  const u = usageOf(tree('claude-code', f), { codex: dir })
  assert.deepEqual(u.context, { used: 122, window: 1_000_000 })
  assert.deepEqual(u.tokens, { input: 113, output: 16, cached: 110 })
})

test('context windows: current Claude models have 1M, older 200k, never below what was used', () => {
  assert.equal(windowFor('claude-opus-5-5'), 1_000_000)
  assert.equal(windowFor('claude-haiku-5-5'), 1_000_000)
  assert.equal(windowFor('claude-3-5-sonnet-20241022'), 200_000)
  assert.equal(windowFor('claude-sonnet-4-5'), 200_000)
  assert.equal(windowFor('claude-sonnet-4-5', 366_000), 1_000_000)
  assert.equal(windowFor('claude-sonnet-4-5[1m]'), 1_000_000)
})
