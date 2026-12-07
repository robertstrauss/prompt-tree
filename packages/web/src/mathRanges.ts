// Where the math is in markdown source, for the editor's live preview. Pure (tested).
//   display: $$…$$, \[…\], \begin{env}…\end{env} (a top-level environment KaTeX knows)
//   inline:  $…$ (the same rule as rendering: never shell variables or prices), \(…\)
// Code (fenced and inline) holds no math.

export interface MathRange { from: number; to: number; tex: string; display: boolean }

const ENVS = 'equation|align|alignat|gather|multline|flalign|eqnarray|split|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|cases|array|CD'

export function mathRanges(s: string): MathRange[] {
  const out: MathRange[] = []
  const code: [number, number][] = []
  for (const m of s.matchAll(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`/g)) code.push([m.index!, m.index! + m[0].length])
  let ci = 0
  const env = new RegExp(`^\\\\begin\\{(${ENVS})(\\*?)\\}`)
  for (let i = 0; i < s.length; ) {
    while (ci < code.length && code[ci][1] <= i) ci++
    if (ci < code.length && code[ci][0] <= i) { i = code[ci][1]; continue }
    const c = s[i]
    if (c === '\\') {
      const n = s[i + 1]
      if (n === '[' || n === '(') {
        const close = n === '[' ? '\\]' : '\\)'
        const j = s.indexOf(close, i + 2)
        if (j > i + 2) { out.push({ from: i, to: j + 2, tex: s.slice(i + 2, j), display: n === '[' }); i = j + 2; continue }
      }
      const m = s.slice(i, i + 40).match(env)
      if (m) {
        const end = `\\end{${m[1]}${m[2]}}`
        const j = s.indexOf(end, i)
        if (j > 0) { out.push({ from: i, to: j + end.length, tex: s.slice(i, j + end.length), display: true }); i = j + end.length; continue }
      }
      i += 2
      continue
    }
    if (c !== '$') { i++; continue }
    if (s[i + 1] === '$') {
      const j = s.indexOf('$$', i + 2)
      if (j > i + 2) { out.push({ from: i, to: j + 2, tex: s.slice(i + 2, j), display: true }); i = j + 2 } else i += 2
      continue
    }
    const j = closing(s, i)
    if (j > 0) { out.push({ from: i, to: j + 1, tex: s.slice(i + 1, j), display: false }); i = j + 1 } else i++
  }
  return out
}

function closing(s: string, i: number): number {
  if (/\w/.test(s[i - 1] ?? '') || !/\S/.test(s[i + 1] ?? ' ')) return -1
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j]
    if (c === '\n') return -1
    if (c === '\\') { j++; continue }
    if (c === '$') return /\s/.test(s[j - 1]) || /[\w$]/.test(s[j + 1] ?? '') ? -1 : j
  }
  return -1
}
