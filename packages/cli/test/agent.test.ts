import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { branchSession, isLeaf } from '../src/agent.ts'

test('branching a session copies its lines up to the turn, under a new session id', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-agent-'))
  const f = join(dir, 'old.jsonl')
  const L = (uuid: string, parentUuid: string | null, type = 'user') => JSON.stringify({ type, uuid, parentUuid, sessionId: 'old', message: { role: type, content: uuid } })
  writeFileSync(f, [L('a', null), L('b', 'a', 'assistant'), L('c', 'b'), L('d', 'c', 'assistant'), L('e', 'd', 'system')].join('\n') + '\n')
  assert.equal(isLeaf(f, 'd'), true)          // (a system line after it doesn't count)
  assert.equal(isLeaf(f, 'b'), false)
  const s = branchSession(f, 'b')
  const lines = readFileSync(s.file, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.deepEqual(lines.map(o => o.uuid), ['a', 'b'])
  assert.ok(lines.every(o => o.sessionId === s.sessionId) && s.sessionId !== 'old')
  assert.equal(readFileSync(f, 'utf8').split('\n').length, 6)       // the original is untouched
})
