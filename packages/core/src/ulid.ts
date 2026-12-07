import { createHash, randomBytes } from 'node:crypto'

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'  // Crockford

function enc(bytes: Uint8Array, chars: number): string {
  // big-endian base32 of the low `chars*5` bits
  let n = 0n
  for (const b of bytes) n = (n << 8n) | BigInt(b)
  let s = ''
  for (let i = 0; i < chars; i++) { s = B32[Number(n & 31n)] + s; n >>= 5n }
  return s
}

function timePart(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0
  let s = ''
  let t = Math.floor(ms)
  for (let i = 0; i < 10; i++) { s = B32[t % 32] + s; t = Math.floor(t / 32) }
  return s
}

/** ULID whose time part is `ts` (the event time, so ids sort by when things happened). */
export function ulid(ts: string | number = Date.now(), seed?: string): string {
  const ms = typeof ts === 'number' ? ts : Date.parse(ts)
  const rnd = seed === undefined ? randomBytes(10) : createHash('sha256').update(seed).digest().subarray(0, 10)
  return timePart(ms) + enc(rnd, 16)
}

/** Deterministic id for an imported item: re-importing the same source gives the same id. */
export const importId = (ts: string, adapter: string, key: string) => ulid(ts, `${adapter}\u0000${key}`)

export const ulidTime = (id: string): number => {
  let t = 0
  for (const c of id.slice(0, 10)) t = t * 32 + B32.indexOf(c)
  return t
}
