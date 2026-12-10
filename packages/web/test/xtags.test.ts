import { test } from 'node:test'
import assert from 'node:assert/strict'
import { splitTags } from '../src/xtags.ts'

const shape = (s: string) => splitTags(s).map(x => x.t === 'tag' ? `<${x.name}>${x.body}` : x.s.trim())

test('outermost non-HTML tags only, nested same-name matched, code and HTML left alone', () => {
  assert.deepEqual(shape('Hi\n<skill_info name="x">\n<a>link</a> <skill_info>inner</skill_info>\n</skill_info>\nafter'),
    ['Hi', '<skill_info><a>link</a> <skill_info>inner</skill_info>', 'after'])
  assert.deepEqual(shape('use `<tool>x</tool>` here'), ['use `<tool>x</tool>` here'])
  assert.deepEqual(shape('```\n<tool>x</tool>\n```'), ['```\n<tool>x</tool>\n```'])
  assert.deepEqual(shape('<details><summary>s</summary>b</details>'), ['<details><summary>s</summary>b</details>'])
  assert.deepEqual(shape('a <open> never closed'), ['a <open> never closed'])
  assert.deepEqual(shape('<command-name>/x</command-name><command-args>y</command-args>'), ['<command-name>/x', '<command-args>y'])
})
