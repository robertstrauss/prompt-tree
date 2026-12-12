import { test } from 'node:test'
import assert from 'node:assert/strict'
import { familyOf, pageOf } from '../src/mod.ts'

test('pages: widgets and published artifacts', () => {
  assert.deepEqual(pageOf('mcp__pt-render__show_widget', { title: 't', widget_code: '<b>x</b>' }), { kind: 'widget', title: 't', html: '<b>x</b>' })
  assert.equal(pageOf('mcp__claude-artifacts__publish_version', { title: 'R', content: '<!doctype html>' })?.html, '<!doctype html>')
  assert.equal(pageOf('mcp__claude-artifacts__publish_files', { title: 'R', files: [{ as: 'index.html', path: '/a/index.html' }] })?.file, '/a/index.html')
  assert.equal(pageOf('mcp__claude-artifacts__edit_version', { edits: [] }), undefined)
  assert.equal(pageOf('Bash', { command: 'ls' }), undefined)
})

test('icons by the model\'s maker', () => {
  assert.equal(familyOf('gpt-6-luna'), 'openai')
  assert.equal(familyOf('codex/gpt-6-luna'), 'openai')
  assert.equal(familyOf('claude-opus-5-5'), 'anthropic')
  assert.equal(familyOf('gemini-3-pro'), 'google')
  assert.equal(familyOf('llama3.3:70b'), 'meta')
  assert.equal(familyOf('qwen2.5-coder'), 'qwen')
  assert.equal(familyOf('mystery-model'), undefined)
})
