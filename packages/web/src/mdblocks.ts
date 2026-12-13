// A reply being written, in blocks (md.tsx draws each once it is finished).
/** Text being written, cut at blank lines outside code and display math, so the finished blocks
 *  (unchanged, memoized) aren't parsed and drawn again for every few words: only the last one is. */
export function blocks(md: string): string[] {
  const out: string[] = []
  let cur: string[] = [], fence = '', math = false
  const lines = md.split('\n')
  lines.forEach((l, i) => {
    const t = l.trim()
    if (fence) { if (t.startsWith(fence)) fence = '' }
    else if (/^(```|~~~)/.test(t)) fence = t.slice(0, 3)
    else if (t === '\\[') math = true
    else if (t === '\\]') math = false
    else if (t === '$$' || (t.startsWith('$$') !== t.endsWith('$$'))) math = !math
    const next = lines[i + 1] ?? ''
    if (!t && !fence && !math && cur.length && next && !/^\s/.test(next)) { out.push(cur.join('\n')); cur = [] }
    else cur.push(l)
  })
  if (cur.length) out.push(cur.join('\n'))
  return out.map(b => b.replace(/\s+$/, '')).filter(Boolean)
}
