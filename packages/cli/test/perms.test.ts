import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as perms from '../src/perms.ts'

test('always-allow rules: specific, and never for credentials, push or rm -rf', () => {
  assert.equal(perms.ruleFor('Bash', { command: 'pnpm test' }), 'Bash(pnpm test)')
  assert.equal(perms.ruleFor('Bash', { command: 'git push origin main' }), null)
  assert.equal(perms.ruleFor('Bash', { command: 'rm -rf build' }), null)
  assert.equal(perms.ruleFor('Write', { file_path: '/p/a.txt' }), 'Write(//p/a.txt)')
  assert.equal(perms.ruleFor('MultiEdit', { file_path: '/p/a.ts' }), 'Edit(//p/a.ts)')
  assert.equal(perms.ruleFor('Read', { file_path: '/u/.codex/auth.json' }), null)
  assert.equal(perms.ruleFor('Read', { file_path: '/p/.env' }), null)
  assert.equal(perms.ruleFor('WebFetch', { url: 'https://example.com/x' }), 'WebFetch(domain:example.com)')
})

test('suggestions: the project, its scripts, deny push and credentials; merged without removing', () => {
  const d = mkdtempSync(join(tmpdir(), 'ptperm-'))
  writeFileSync(join(d, 'package.json'), JSON.stringify({ scripts: { test: 'x', build: 'y' } }))
  writeFileSync(join(d, 'pnpm-lock.yaml'), '')
  const s = perms.suggestion('claude', d) as any
  assert.ok(s.permissions.allow.includes(`Edit(/${d}/**)`))
  assert.ok(s.permissions.allow.includes('Bash(pnpm test:*)'))
  assert.ok(s.permissions.deny.includes('Bash(git push:*)'))
  assert.ok(s.permissions.deny.includes('Read(~/.codex/auth.json)'))
  perms.write('claude', d, JSON.stringify({ permissions: { allow: ['Bash(make:*)'] }, model: 'x' }))
  const m = perms.applySuggestion('claude', d)
  const j = JSON.parse(m.text)
  assert.ok(j.permissions.allow.includes('Bash(make:*)') && j.permissions.allow.includes('Bash(pnpm build:*)'))
  assert.equal(j.model, 'x')
  assert.throws(() => perms.write('claude', d, '{bad'), /not valid JSON/)
  assert.throws(() => perms.write('claude', d, '{"permissions":{"allow":"x"}}'), /lists/)
  assert.deepEqual(perms.codexSettings(d), {})
  perms.applySuggestion('codex', d)
  assert.equal(perms.codexSettings(d).sandbox, 'workspace-write')
  assert.ok(readFileSync(join(d, '.prompt-tree', 'codex.json'), 'utf8'))
})

test('questions: answered once, waiters told, unknown ids missing', async () => {
  let told = 0
  perms.ask({ id: 'q1', run: 'r', agent: 'codex', tool: 'Bash', input: {}, cwd: '', asked: '' }, () => told++)
  perms.ask({ id: 'q1', run: 'r', agent: 'codex', tool: 'Bash', input: {}, cwd: '', asked: '' }, () => told++)
  assert.equal(told, 1)
  const w = perms.wait('q1', 2000)
  perms.answer('q1', { behavior: 'deny' })
  assert.deepEqual(await w, { behavior: 'deny' })
  assert.equal(await perms.wait('nope'), 'missing')
  assert.equal(perms.answer('q1', { behavior: 'allow' }), undefined)
})
