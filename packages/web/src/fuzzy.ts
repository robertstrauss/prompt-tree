// Matching for the command palette, ranked by how closely each word matches (SPEC §15.x). Per query
// word, best tier first: the whole text, a prefix of it, the start of a word, anywhere as a substring,
// word initials ("lr" → "Lit Review"), and last a compact subsequence (its letters close together).
// Letters scattered across the text don't match at all. Several words must all match; their scores
// add, so more and closer matches rank higher, and among equals a shorter text and an earlier hit win.

const SEP = /[\s/_\-.:·,()[\]]/
const wordStart = (s: string, i: number) => i === 0 || SEP.test(s[i - 1]) || (/[a-z]/.test(s[i - 1]) && /[A-Z]/.test(s[i]))

/** The score of `q` in `s` (higher is better) and the matched positions; null when it doesn't match. */
export function fuzzy(q: string, s: string): { score: number; at: number[] } | null {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return { score: 0, at: [] }
  const low = s.toLowerCase()
  let score = 0
  const at: number[] = []
  if (low === words.join(' ')) return { score: 10_000, at: [...low].map((_, i) => i) }
  for (const w of words) {
    const m = word(w, s, low)
    if (!m) return null
    score += m.score
    at.push(...m.at)
  }
  return { score: score - s.length * 0.05, at: [...new Set(at)].sort((a, b) => a - b) }
}

function word(w: string, s: string, low: string): { score: number; at: number[] } | null {
  const span = (from: number) => Array.from({ length: w.length }, (_, i) => from + i)
  // a substring: best at the very start, then at a word's start, then anywhere
  let best = -1, bestStart = false
  for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + 1)) {
    const st = wordStart(s, i)
    if (best < 0 || (st && !bestStart)) { best = i; bestStart = st }
    if (st) break
  }
  if (best >= 0) {
    const whole = bestStart && (best + w.length === low.length || SEP.test(low[best + w.length]))
    const tier = best === 0 ? 1000 : bestStart ? 700 : 400
    return { score: tier + 20 * w.length + (whole ? 150 : 0) - Math.min(best, 60), at: span(best) }
  }
  // initials: each letter starts a word, in order
  const starts = [...low].map((_, i) => i).filter(i => wordStart(s, i))
  const ini: number[] = []
  for (let k = 0, j = 0; k < w.length && j < starts.length; j++) if (low[starts[j]] === w[k]) { ini.push(starts[j]); k++ }
  if (ini.length === w.length && w.length > 1) return { score: 250 + 15 * w.length - Math.min(ini[0], 60), at: ini }
  // a compact subsequence: the letters in order within a short window (best window found greedily from each start)
  if (w.length < 3) return null
  let bestSub: number[] | null = null
  for (let i = low.indexOf(w[0]); i >= 0; i = low.indexOf(w[0], i + 1)) {
    const pos = [i]
    for (let k = 1, j = i + 1; k < w.length; k++) { j = low.indexOf(w[k], j); if (j < 0) break; pos.push(j); j++ }
    if (pos.length === w.length && (!bestSub || pos.at(-1)! - pos[0] < bestSub.at(-1)! - bestSub[0])) bestSub = pos
  }
  if (!bestSub) return null
  const width = bestSub.at(-1)! - bestSub[0] + 1
  if (width > w.length + Math.max(2, Math.ceil(w.length / 2))) return null        // too spread out to be what was meant
  return { score: 100 + 10 * w.length - (width - w.length) * 8 - Math.min(bestSub[0], 60) * 0.5, at: bestSub }
}

/** The items matching `q`, best first (`text` gives what is matched), at most `max`. */
export function rank<T>(q: string, items: T[], text: (x: T) => string, max = 50): { item: T; at: number[] }[] {
  const out: { item: T; at: number[]; score: number }[] = []
  for (const item of items) {
    const m = fuzzy(q, text(item))
    if (m) out.push({ item, at: m.at, score: m.score })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max)
}
