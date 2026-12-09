// Where a displayed equation may break in a small box, best first:
//  1. between separate equations on one line: at a top-level wide space (\quad, \qquad, \hspace, a
//     run of \; \, \ ~), a line break (\\), or after a comma followed by space (the comma stays left)
//  2. only within one that is still too wide: before a relation (=, \le, \approx, …), the relation
//     starting the continued line, as in typeset displays
// "Top level": outside braces, \left…\right and \begin…\end, so nothing is cut inside a fraction, a
// root, a bracket pair or an environment.

const SPACE = /^(\\qquad|\\quad|\\hspace\*?\{[^}]*\}|\\hskip\s*[\d.]+\w*|\\\\(\[[^\]]*\])?)/
const SMALL_SPACE = /^(\\[,;:! ]|~|\\enspace|\\thinspace)/
const REL = /^(=|<|>|\\(?:le|ge|leq|geq|leqslant|geqslant|ne|neq|approx|equiv|sim|simeq|cong|propto|to|mapsto|rightarrow|Rightarrow|longrightarrow|Longrightarrow|iff|Leftrightarrow|coloneqq|eqqcolon|defeq|stackrel\{[^}]*\}\{[^}]*\}|overset\{[^}]*\}\{=\}|ll|gg|subset|subseteq|in)(?![a-zA-Z]))/

/** Walk the top level: f(i, rest) for each position at depth 0; returns false to stop. */
function topLevel(tex: string, f: (i: number) => number | void) {
  let depth = 0
  for (let i = 0; i < tex.length;) {
    const r = tex.slice(i)
    if (r.startsWith('\\left') && !/^[a-zA-Z]/.test(r.slice(5)) || r.startsWith('\\begin{')) { depth++; i += r.startsWith('\\left') ? 5 : 7; continue }
    if (r.startsWith('\\right') && !/^[a-zA-Z]/.test(r.slice(6)) || r.startsWith('\\end{')) { depth--; i += r.startsWith('\\right') ? 6 : 5; continue }
    if (r[0] === '\\' && /^\\[{}]/.test(r)) { i += 2; continue }
    if ('{(['.includes(r[0])) { depth++; i++; continue }
    if ('})]'.includes(r[0])) { depth = Math.max(0, depth - 1); i++; continue }
    if (depth === 0) { const skip = f(i); if (skip) { i += skip; continue } }
    i += r[0] === '\\' ? (/^\\[a-zA-Z]+/.exec(r)?.[0].length ?? 2) : 1
  }
}

/** Separate equations on one line (1). */
export function eqChunks(tex: string): string[] {
  const out: string[] = []
  let from = 0
  const cut = (at: number, next: number) => { const s = tex.slice(from, at).trim(); if (s) out.push(s); from = next }
  topLevel(tex, i => {
    const r = tex.slice(i)
    const big = SPACE.exec(r)
    if (big) { cut(i, i + big[0].length); return big[0].length }
    // a run of small spaces (two or more) is a gap too
    let j = 0, n = 0, m
    while ((m = SMALL_SPACE.exec(r.slice(j)) ?? /^\s+/.exec(r.slice(j)))) { if (!/^\s+$/.test(m[0])) n++; j += m[0].length }
    if (n >= 2) { cut(i, i + j); return j }
    // a comma followed by space: the comma ends the equation before
    if (r[0] === ',') {
      let k = 1, sp = 0
      while ((m = SMALL_SPACE.exec(r.slice(k)) ?? /^\s+/.exec(r.slice(k)) ?? SPACE.exec(r.slice(k)))) { sp++; k += m[0].length }
      if (sp && k < r.length) { cut(i + 1, i + k); return k }
    }
  })
  cut(tex.length, tex.length)
  // a piece that is only punctuation goes with the one before
  return out.reduce<string[]>((a, s) => (a.length && /^[,.;]$/.test(s) ? [...a.slice(0, -1), a.at(-1)! + s] : [...a, s]), [])
}

/** One equation, cut before its relations (2): [lhs, "= a", "= b", …]. */
export function eqRelPieces(tex: string): string[] {
  const cuts: number[] = []
  topLevel(tex, i => {
    const m = REL.exec(tex.slice(i))
    if (!m) return
    // not a leading relation, nor one right after another (a chain like \le =)
    if (tex.slice(0, i).trim() && !REL.test(tex.slice(0, i).trimEnd().slice(-1))) cuts.push(i)
    return m[0].length
  })
  const out: string[] = []
  let from = 0
  for (const c of cuts) { const s = tex.slice(from, c).trim(); if (s) out.push(s); from = c }
  out.push(tex.slice(from).trim())
  return out.filter(Boolean)
}
