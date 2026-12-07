// Semantic search (SPEC §4.3): each turn (its prompt and final answer) is embedded by a local
// embedding model on an OpenAI-compatible endpoint (Ollama, LM Studio, llama.cpp; or PT_EMBED_MODEL
// as `<endpoint>/<model>`), and kept in index.sqlite keyed by the text's hash, so only new or grown
// turns are embedded again. A query is embedded the same way and compared with every turn (cosine;
// brute force is fast enough for tens of thousands of turns). Nothing leaves the machine: cloud
// endpoints are never used for this.
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { ENDPOINTS, type Endpoint } from './local.ts'

const LOCAL = () => ENDPOINTS.filter(e => !e.key || e.id === 'custom')
const EMBEDDY = /embed|bge|e5-|gte|minilm|nomic|mxbai|arctic|jina/i

export interface EmbedModel { ep: Endpoint; name: string; id: string }
export interface Hit { id: string; score: number }

let found: { at: number; m: EmbedModel | null } | null = null
/** The embedding model to use: PT_EMBED_MODEL, or the first one a local endpoint serves (checked every 30 s). */
export async function embedModel(): Promise<EmbedModel | null> {
  if (found && Date.now() - found.at < 30_000) return found.m
  let m: EmbedModel | null = null
  const want = process.env.PT_EMBED_MODEL
  for (const ep of LOCAL()) {
    if (want && !want.startsWith(ep.id + '/')) continue
    try {
      const r = await fetch(`${ep.base}/models`, { signal: AbortSignal.timeout(800) })
      if (!r.ok) continue
      const ids = ((await r.json()) as { data?: { id: string }[] }).data?.map(d => d.id) ?? []
      const name = want ? ids.find(i => `${ep.id}/${i}` === want) ?? (ids.length ? want.slice(ep.id.length + 1) : undefined) : ids.find(i => EMBEDDY.test(i))
      if (name) { m = { ep, name, id: `${ep.id}/${name}` }; break }
    } catch { /* not running */ }
  }
  found = { at: Date.now(), m }
  return m
}

async function embed(m: EmbedModel, input: string[]): Promise<Float32Array[]> {
  const r = await fetch(`${m.ep.base}/embeddings`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: m.name, input }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!r.ok) throw new Error(`${m.id}: ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`)
  const j = (await r.json()) as { data: { index?: number; embedding: number[] }[] }
  const out = new Array<Float32Array>(input.length)
  j.data.forEach((d, i) => { out[d.index ?? i] = unit(Float32Array.from(d.embedding)) })
  return out
}

const unit = (v: Float32Array) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; for (let i = 0; i < v.length; i++) v[i] /= s; return v }
const hash = (s: string) => createHash('sha1').update(s).digest('base64url').slice(0, 16)

export class Embeddings {
  private vecs = new Map<string, { h: string; v: Float32Array }>()   // turn → vector (for the current model)
  private loadedFor = ''
  private busy: Promise<void> | null = null
  /** How far the embedding has got: turns with a vector of the current model / all turns. */
  progress = { done: 0, total: 0 }
  error: string | null = null
  private failedAt = 0

  private db: DatabaseSync
  constructor(db: DatabaseSync) {
    this.db = db
    db.exec('create table if not exists emb (id text not null, model text not null, h text not null, v blob not null, primary key (id, model))')
  }

  private load(model: string) {
    if (this.loadedFor === model) return
    this.vecs.clear()
    for (const r of this.db.prepare('select id, h, v from emb where model = ?').iterate(model) as Iterable<{ id: string; h: string; v: Uint8Array }>)
      this.vecs.set(r.id, { h: r.h, v: new Float32Array(r.v.buffer.slice(r.v.byteOffset, r.v.byteOffset + r.v.byteLength)) })
    this.loadedFor = model
  }

  /** Embed the turns that have no vector for their current text yet, in the background (one run at a time). */
  update(m: EmbedModel, turns: { id: string; text: string }[]): void {
    this.load(m.id)
    const todo = turns.filter(t => t.text.trim() && this.vecs.get(t.id)?.h !== hash(t.text))
    this.progress = { done: turns.length - todo.length, total: turns.length }
    if (!todo.length || this.busy || Date.now() - this.failedAt < 60_000) return   // after a failure, retry once a minute
    const put = this.db.prepare('insert or replace into emb (id, model, h, v) values (?, ?, ?, ?)')
    this.busy = (async () => {
      try {
        for (let i = 0; i < todo.length; i += 32) {
          const part = todo.slice(i, i + 32)
          const vs = await embed(m, part.map(t => t.text.slice(0, 2000)))
          this.db.exec('begin')
          part.forEach((t, k) => {
            const h = hash(t.text)
            put.run(t.id, m.id, h, new Uint8Array(vs[k].buffer))
            this.vecs.set(t.id, { h, v: vs[k] })
          })
          this.db.exec('commit')
          this.progress.done += part.length
        }
        this.error = null
      } catch (e) { this.error = (e as Error).message; this.failedAt = Date.now() } finally { this.busy = null }
    })()
  }

  /** Turns close in meaning to `q`: at most `k`, and only those near the best match (scores are
   *  model-dependent, so the cut is relative). */
  async query(m: EmbedModel, q: string, k = 40): Promise<Hit[]> {
    this.load(m.id)
    if (!this.vecs.size) return []
    const [qv] = await embed(m, [q])
    const all: Hit[] = []
    for (const [id, { v }] of this.vecs) {
      if (v.length !== qv.length) continue
      let s = 0
      for (let i = 0; i < v.length; i++) s += v[i] * qv[i]
      all.push({ id, score: s })
    }
    all.sort((a, b) => b.score - a.score)
    const best = all[0]?.score ?? 0
    return all.slice(0, k).filter(h => h.score >= best * 0.9 && h.score > 0.3)
  }
}

/** Merge exact (BM25 order) and semantic hits by reciprocal rank: a turn found both ways ranks first. */
export function fuse(exact: string[], semantic: string[], k = 60): string[] {
  const s = new Map<string, number>()
  exact.forEach((id, r) => s.set(id, (s.get(id) ?? 0) + 1 / (k + r)))
  semantic.forEach((id, r) => s.set(id, (s.get(id) ?? 0) + 1 / (k + r)))
  return [...s].sort((a, b) => b[1] - a[1]).map(([id]) => id)
}
