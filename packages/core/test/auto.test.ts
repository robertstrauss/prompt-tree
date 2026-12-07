import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAutomated } from '../src/turns.ts'
import { eqRows } from '../../web/src/prepare.ts'

test('automated prompts: harness tags and markers, not prompts that quote them', () => {
  for (const s of [
    '<task-notification>\n<task-id>bk3</task-id>\n<summary>Monitor event</summary>\n<event>FINAL acc=0.33</event>\n</task-notification>',
    '<command-message>unconcise</command-message>\n<command-name>/unconcise</command-name>',
    '<command-name>/concise</command-name><command-args>4</command-args>',
    '<local-command-stdout>Login successful</local-command-stdout>',
    '[Request interrupted by user]', '[Request interrupted by user for tool use]',
  ]) assert.equal(isAutomated(s), true, s)
  for (const s of [
    'Why does <task-notification> show up as a node?',
    '<command-name>/init</command-name><command-args>focus on the API layer</command-args>',
    'plain prompt', '',
  ]) assert.equal(isAutomated(s), false, s)
})

test('a long flat equation stacks into rows', () => {
  assert.equal(eqRows('x = y', 476), 1)
  assert.ok(eqRows('r_k(\\lambda) = \\prod_{j=1}^{k}\\left(1-\\frac{\\lambda}{\\theta_j}\\right) = \\frac{\\det(T_k - \\lambda)}{\\det T_k} + a + b + c + d + e + f + g', 200) >= 2)
  assert.equal(eqRows('a \\\\ b', 476), 2)
})
