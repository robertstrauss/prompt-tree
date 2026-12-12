// Which text is math. Pure, so it can be tested without the browser.
//   everyone: $…$, $$…$$, \(…\), \[…\], and a line that is [ … ] (or [ / … / ] on lines of their own, as
//     Codex writes display math when its backslashes are lost) holding LaTeX KaTeX can read
//   an agent's text, also: LaTeX written bare in a sentence (no delimiters), found from its commands:
//     see bareMath. Never set off by underscores (file_names, _italics_) or by unknown \words
import katex from 'katex'

/** Escape every `$` that does not open or close plausible math, and turn the other ways of writing math
 *  into `$`/`$$`. Code (fenced and inline) is left alone. */
export function guardDollars(md: string, o: { agent?: boolean } = {}): string {
  return md.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)/g).map((p, i) => (i % 2 ? p : guardText(p, !!o.agent))).join('')
}

const ok = new Map<string, boolean>()
/** KaTeX reads it (so it is LaTeX, not a word in brackets). */
export function validTex(tex: string, display = false): boolean {
  const k = `${display ? 1 : 0}${tex}`
  let v = ok.get(k)
  if (v === undefined) {
    try { katex.renderToString(tex, { throwOnError: true, displayMode: display, strict: 'ignore' }); v = true } catch { v = false }
    if (ok.size > 2000) ok.clear()
    ok.set(k, v)
  }
  return v
}

const disp = (m: string) => `\n$$\n${m.trim()}\n$$\n`

function guardText(s: string, agent: boolean): string {
  // \( … \) and \[ … \] (as Codex and GPT models write math): the same as $ … $ and $$ … $$
  s = s.replace(/\\\[([\s\S]+?)\\\]/g, (all, m: string) => (validTex(m.trim(), true) ? disp(m) : all))
    .replace(/\\\(([^\n]+?)\\\)/g, (all, m: string) => (validTex(m.trim()) ? `$${m.trim()}$` : all))
  // [ … ] as a line of its own, or [ and ] on lines of their own around it: display math when what is
  // inside has a LaTeX command and KaTeX reads it (a task box, a citation or a link never does)
  s = s.replace(/^[ \t]*\[[ \t]*\n([\s\S]+?)\n[ \t]*\][ \t]*$/gm, (all, m: string) => (texLike(m) && validTex(m.trim(), true) ? disp(m) : all))
    .replace(/^[ \t]*\[[ \t]+([^\n]+?)[ \t]+\][ \t]*$/gm, (all, m: string) => (texLike(m) && validTex(m.trim(), true) ? disp(m) : all))
  // an agent's [ … ] inside a sentence (spaces inside, not a link): display math too
  if (agent) s = s.replace(/(^|[ \t])\[[ \t]+([^\n\]]*\\[a-zA-Z][^\n]*?)[ \t]+\](?!\()/gm, (all, pre: string, m: string) => (texLike(m) && validTex(m.trim(), true) ? pre + disp(m) : all))
  // a line that is just `$$…$$` is display math (as in Obsidian), not inline: give it lines of its own
  s = s.replace(/^[ \t]*\$\$([^\n]+?)\$\$[ \t]*$/gm, '\n$$$$\n$1\n$$$$\n')
  let out = ''
  for (let i = 0; i < s.length; ) {
    const c = s[i]
    if (c === '\\') { out += s.slice(i, i + 2); i += 2; continue }
    if (c !== '$') { out += c; i++; continue }
    if (s[i + 1] === '$') {                                // display math, through the closing $$
      const j = s.indexOf('$$', i + 2)
      if (j > i + 2) { out += s.slice(i, j + 2); i = j + 2 } else { out += '\\$\\$'; i += 2 }
      continue
    }
    const j = closing(s, i)
    if (j > 0) { out += s.slice(i, j + 1); i = j + 1 } else { out += '\\$'; i++ }
  }
  if (!agent) return out
  // the text between the math found so far: LaTeX written bare
  return out.split(/(\$\$[\s\S]*?\$\$|(?<!\\)\$(?:\\.|[^$\n])+?\$)/g).map((p, i) => (i % 2 ? p : bareMath(p))).join('')
}

/** Inline math opens before a non-space and not after a word character; closes after a non-space and
 *  not before a word character, digit or `$`; stays on one line. */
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

// ---- bare LaTeX in an agent's sentences ------------------------------------------------------------

// Commands that start (and may be in) a bare span. Anything else after a backslash (\n, \d, a Windows
// path's \Users) is not math.
const SYMBOLS = 'alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega ' +
  'infty ell hbar emptyset varnothing aleph prime angle top bot dagger star ast bullet ldots cdots vdots ddots dots Re Im ' +
  'frac dfrac tfrac sqrt binom mathbb mathbf mathcal mathrm mathit mathsf mathfrak boldsymbol operatorname text hat bar tilde vec dot ddot ' +
  'overline underline widehat widetilde overbrace underbrace langle rangle lvert rvert lVert rVert lfloor rfloor lceil rceil left right big Big bigg Bigg displaystyle'
// operators: a space next to one may be crossed (x \cdot y, \sum_i x_i, \sin x, \nabla f)
const OPERATORS = 'cdot times div pm mp leq geq le ge neq ne approx sim simeq cong equiv propto in notin ni subset subseteq supset supseteq cup cap setminus ' +
  'to rightarrow leftarrow Rightarrow Leftarrow leftrightarrow Leftrightarrow mapsto implies iff gets land lor neg wedge vee forall exists nexists ' +
  'perp parallel mid otimes oplus odot ominus circ ll gg sum prod coprod int iint iiint oint bigcup bigcap lim limsup liminf sup inf max min argmax argmin ' +
  'log ln exp sin cos tan cot sec csc sinh cosh tanh arcsin arccos arctan det dim ker deg gcd arg Pr partial nabla quad qquad pmod bmod mod'
const OPS = new Set(OPERATORS.split(' ')), CMDS = new Set([...SYMBOLS.split(' '), ...OPS])

/** Has a LaTeX command KaTeX knows of (what [ … ] needs to be taken as math). */
function texLike(s: string) { return [...s.matchAll(/\\([a-zA-Z]+)/g)].some(m => CMDS.has(m[1])) }

type Tok = { k: 'cmd' | 'op' | 'letter' | 'num' | 'script' | 'group' | 'sym' | 'punct' | 'open' | 'close' | 'space' | 'stop'; s: string; at: number; opcmd?: boolean }

/** `{…}` from `i` (balanced, one line): its end, or -1. */
function group(s: string, i: number): number {
  let d = 0
  for (let j = i; j < s.length; j++) {
    const c = s[j]
    if (c === '\n') return -1
    if (c === '\\') { j++; continue }
    if (c === '{') d++
    else if (c === '}' && --d === 0) return j + 1
  }
  return -1
}

function tokens(s: string): Tok[] {
  const out: Tok[] = []
  for (let i = 0; i < s.length; ) {
    const c = s[i], at = i
    if (c === '\\') {
      const m = /^\\([a-zA-Z]+)/.exec(s.slice(i, i + 40))
      // a known command, not inside a word or a path (foo\alpha, C:\Users\theta)
      const before = s.slice(Math.max(0, i - 2), i)
      if (m && CMDS.has(m[1]) && !/[a-zA-Z]{2}$|[\\/:.]$|[a-zA-Z0-9][\\/]$/.test(before)) {
        let j = i + m[0].length
        if (m[1] === 'sqrt' && s[j] === '[') { const k = s.indexOf(']', j); if (k > 0 && k - j < 12) j = k + 1 }
        while (s[j] === '{') { const k = group(s, j); if (k < 0) break; j = k }
        if (/^(left|right|big|Big|bigg|Bigg)$/.test(m[1]) && /[()[\]|.]/.test(s[j] ?? '')) j++
        else if (/^(left|right)$/.test(m[1]) && s[j] === '\\') { const n = /^\\([a-zA-Z]+|[{}|])/.exec(s.slice(j)); if (n) j += n[0].length }
        out.push({ k: 'cmd', s: s.slice(i, j), at, opcmd: OPS.has(m[1]) }); i = j; continue
      }
      if (/^\\[{}|,;! ]/.test(s.slice(i, i + 2))) { out.push({ k: 'sym', s: s.slice(i, i + 2), at }); i += 2; continue }   // \{ \} \| \, …
      out.push({ k: 'stop', s: m ? m[0] : c, at }); i += m ? m[0].length : 1; continue
    }
    if (/[a-zA-Z]/.test(c)) {
      const m = /^[a-zA-Z]+/.exec(s.slice(i))![0]
      // one letter is a variable; a word is prose, and ends math
      out.push({ k: m.length === 1 ? 'letter' : 'stop', s: m, at }); i += m.length; continue
    }
    if (/[0-9]/.test(c)) { const m = /^[0-9]+(?:\.[0-9]+)?/.exec(s.slice(i))![0]; out.push({ k: 'num', s: m, at }); i += m.length; continue }
    if (c === '_' || c === '^') {
      // a script: onto a group, one letter or digit, or a command; never onto a word (file_name, _italic_)
      const n = s[i + 1] ?? ''
      let j = -1
      if (n === '{') j = group(s, i + 1)
      else if (/[a-zA-Z0-9]/.test(n) && !/[a-zA-Z0-9]/.test(s[i + 2] ?? '')) j = i + 2
      else if (/[0-9]/.test(n) && c === '^') j = i + 2
      else if (n === '\\') { const m = /^\\([a-zA-Z]+)/.exec(s.slice(i + 1)); if (m && CMDS.has(m[1])) j = i + 1 + m[0].length }
      if (j > 0) { out.push({ k: 'script', s: s.slice(i, j), at }); i = j; continue }
      out.push({ k: 'stop', s: c, at }); i++; continue
    }
    if (c === '{') { const j = group(s, i); if (j > 0) { out.push({ k: 'group', s: s.slice(i, j), at }); i = j; continue } }
    if (c === ' ' || c === '\t') { const m = /^[ \t]+/.exec(s.slice(i))![0]; out.push({ k: 'space', s: m, at }); i += m.length; continue }
    if ('+-=<>/|\''.includes(c)) { out.push({ k: 'op', s: c, at }); i++; continue }
    if (',.;:!'.includes(c)) { out.push({ k: 'punct', s: c, at }); i++; continue }
    if ('(['.includes(c)) { out.push({ k: 'open', s: c, at }); i++; continue }
    if (')]'.includes(c)) { out.push({ k: 'close', s: c, at }); i++; continue }
    out.push({ k: 'stop', s: c, at }); i++
  }
  return out
}

/** Bare LaTeX in text (no $ in it): each span that has a known command, grown over what math is made of
 *  next to it, wrapped in $…$ when KaTeX reads it. */
export function bareMath(s: string): string {
  if (!s.includes('\\')) return s
  return s.split('\n').map(line => {
    if (!/\\[a-zA-Z]/.test(line) || /^\s*(?:\[[^\]]*\]:|<)/.test(line)) return line   // (link definitions, HTML)
    const t = tokens(line)
    const spans: [number, number][] = []
    for (let i = 0; i < t.length; i++) {
      if (t[i].k !== 'cmd') continue
      if (spans.length && spans.at(-1)![1] > i) continue
      let a = i, b = i
      // a space is crossed only beside an operator (x = \alpha, x \cdot y), between two commands, after an
      // argument or a script (\frac{1}{2} m, x^2 y), or into a letter with a script (m v^2): not from a lone
      // word-like letter (the "a" in "a \theta")
      const crosses = (li: number, ri: number) => {
        const l = t[li], r = t[ri]
        return l.k === 'op' || r.k === 'op' || !!l.opcmd || !!r.opcmd || (l.k === 'cmd' && r.k === 'cmd') ||
          ((l.s.endsWith('}') || l.k === 'script') && r.k !== 'punct') || (r.k === 'letter' && t[ri + 1]?.k === 'script' && l.k !== 'punct')
      }
      const math = (k: Tok['k']) => k !== 'stop' && k !== 'space'
      for (;;) {
        const n = t[b + 1]
        if (!n || n.k === 'stop') break
        if (n.k === 'space') { const r = t[b + 2]; if (r && math(r.k) && r.k !== 'punct' && crosses(b, b + 2)) { b += 2; continue } break }
        if (n.k === 'punct' && t[b].k === 'punct') break
        b++
      }
      for (;;) {
        const p = t[a - 1]
        if (!p || p.k === 'stop') break
        if (p.k === 'space') { const l = t[a - 2]; if (l && math(l.k) && l.k !== 'punct' && crosses(a - 2, a)) { a -= 2; continue } break }
        if (p.k === 'punct') break
        a--
      }
      // trimmed: punctuation and dangling operators at the ends; brackets that close nothing
      const edge = (x: Tok, end: boolean) => x.k === 'punct' || (x.k === 'op' && (end ? x.s !== '\'' && x.s !== '|' : x.s !== '-' && x.s !== '|'))
      for (;;) {
        while (b > a && edge(t[b], true)) b--
        while (a < b && edge(t[a], false)) a++
        let depth = 0, bad = false
        for (let k = a; k <= b; k++) { if (t[k].k === 'open') depth++; else if (t[k].k === 'close' && --depth < 0) { bad = true; break } }
        if (!bad && depth === 0) break
        if (t[b].k === 'close' && (bad || depth < 0)) b--
        else if (t[a].k === 'open') a++
        else if (t[b].k === 'open') b--
        else if (t[a].k === 'close') a++
        else break
        if (a > b) break
      }
      if (a > b || !t.slice(a, b + 1).some(x => x.k === 'cmd')) continue
      spans.push([a, b + 1])
    }
    let out = '', at = 0
    for (const [a, b] of spans) {
      const from = t[a].at, to = t[b - 1].at + t[b - 1].s.length, tex = line.slice(from, to)
      if (!validTex(tex)) continue
      out += line.slice(at, from) + `$${tex}$`; at = to
    }
    return out + line.slice(at)
  }).join('\n')
}
