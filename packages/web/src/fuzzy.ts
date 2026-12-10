// Fuzzy matching for the command palette: every query character in order; contiguous runs, word starts
// and an early first hit score higher. Several space-separated words must all match.

/** The score of `q` in `s` (higher is better) and the matched positions; null when it doesn't match. */
export function fuzzy(q: string, s: string): { score: number; at: number[] } | null {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return { score: 0, at: [] }
  const low = s.toLowerCase()
  let score = 0
  const at: number[] = []
  for (const w of words) {
    // the whole word as a substring beats a scattered match
    const sub = low.indexOf(w)
    if (sub >= 0) {
      const start = sub === 0 || /[\s/_\-.]/.test(low[sub - 1])
      score += 10 * w.length + (start ? 15 : 0) - Math.min(sub, 30) * 0.2
      for (let i = 0; i < w.length; i++) at.push(sub + i)
      continue
    }
    let i = 0, run = 0, first = -1
    for (const c of w) {
      const j = low.indexOf(c, i)
      if (j < 0) return null
      if (first < 0) first = j
      run = j === i && at.length ? run + 1 : 0
      const start = j === 0 || /[\s/_\-.]/.test(low[j - 1])
      score += 1 + run * 2 + (start ? 4 : 0)
      at.push(j)
      i = j + 1
    }
    score -= Math.min(first, 30) * 0.2
  }
  return { score: score - s.length * 0.01, at: [...new Set(at)].sort((a, b) => a - b) }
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
