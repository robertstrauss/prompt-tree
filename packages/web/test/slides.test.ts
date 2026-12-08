import { test } from 'node:test'
import assert from 'node:assert/strict'
import { previewOf, slidesOf, type PVisual } from '../src/prepare.ts'

const code = (src: string) => ({ k: 'code', node: 'n', lang: 'sh', src }) as unknown as PVisual
const img = { k: 'image', node: 'n', blob: 'b', mime: 'image/png' } as unknown as PVisual

test('short code stacks like equations; a big visual is a slide of its own', () => {
  const s = slidesOf([code('ls -la'), code('git status'), img, code('a\nb\nc\nd\ne\nf\ng\nh')], 500)
  assert.deepEqual(s.map(x => x.items.length), [2, 1, 1])
  assert.ok(s[0].h < 100)
  const p = previewOf([code('ls'), code('pwd')], 500)
  assert.equal(p.shown.length, 2)
})
