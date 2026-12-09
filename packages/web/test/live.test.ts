import { test } from 'node:test'
import assert from 'node:assert/strict'
import { liveInit, liveStep, liveText, liveStatus } from '../src/livestate.ts'

test('stream-json folds into text, thinking, steps and to-dos as it comes', () => {
  const ev = [
    { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Look at the file\nthen answer' } } },
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Look at the file\nthen answer' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'TodoWrite', input: { todos: [{ content: 'Read it', status: 'in_progress', activeForm: 'Reading it' }] } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/a/b/notes.md' } }] } },
  ]
  let l = liveInit()
  for (const e of ev) l = liveStep(l, e)
  assert.equal(liveStatus(l), 'Reading notes.md')
  assert.equal(l.todos?.[0].activeForm, 'Reading it')
  l = liveStep(l, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2' }] } })
  assert.ok(l.steps.at(-1)!.done)
  l = liveStep(l, { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } })
  l = liveStep(l, { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } } })
  assert.equal(liveText(l), 'Hel')
  l = liveStep(l, { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } } })
  l = liveStep(l, { type: 'assistant', message: { content: [{ type: 'text', text: 'Hello' }] } })
  assert.equal(liveText(l), 'Hello')
})
