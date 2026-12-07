import { test } from 'node:test'
import assert from 'node:assert/strict'
import { darken } from '../src/dark.ts'

const L = (c: string) => { const [r, g, b] = c.match(/\d+/g)!.map(Number); return (Math.max(r, g, b) + Math.min(r, g, b)) / 510 }

test('dark mode: greys flip, inks stay readable, shadows stay', () => {
  assert.ok(L(darken('#fff')) < 0.2)                       // cards → dark
  assert.ok(L(darken('#1d1d1f')) > 0.8)                    // ink → light
  assert.ok(L(darken('#d9d6cf')) > L(darken('#fff')))      // hairlines stay visible on cards
  assert.ok(L(darken('#b3261e')) >= 0.6)                   // a red ink becomes lighter, keeps its hue
  assert.ok(L(darken('#efeafe')) < 0.2)                    // a pale tint becomes a dark tint
  assert.equal(darken('rgba(0,0,0,.12)'), 'rgba(0,0,0,.12)')
  assert.match(darken('rgba(255,255,255,.94)'), /^rgba\(\d+,\d+,\d+,0\.94\)$/)
})
