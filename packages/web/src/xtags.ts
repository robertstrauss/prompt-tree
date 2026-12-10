// Structured input inside a message (`<skill_info>…</skill_info>`, `<command-args>…`, tool output an
// agent was given): its outermost tags found, so the chat view can show each as a closed box with the
// tag's name. Only tags that aren't HTML (markdown may use those) and only outside code (fences, inline
// backticks); a tag nested in one of the same name is matched to its own close.
export type Seg = { t: 'text'; s: string } | { t: 'tag'; name: string; attrs: string; body: string }

const HTML = new Set(('a abbr b big blockquote br caption center cite code col dd del details dfn div dl dt em figcaption figure font ' +
  'h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p picture pre q s samp small source span strike strong sub summary sup ' +
  'table tbody td tfoot th thead tr tt u ul var video audio iframe svg math script style').split(' '))

const OPEN = /<([A-Za-z][\w.:-]*)(\s[^<>]*)?>/g

/** Ranges of code (fences and inline backticks), where tags are left alone. */
function codeRanges(s: string): [number, number][] {
  const out: [number, number][] = []
  const fence = /^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\1\2[`~]*[ \t]*(?=\n|$)|$)/gm
  for (const m of s.matchAll(fence)) out.push([m.index!, m.index! + m[0].length])
  const inl = /(`+)[^`\n][\s\S]*?\1/g
  for (const m of s.matchAll(inl)) if (!out.some(([a, b]) => m.index! >= a && m.index! < b)) out.push([m.index!, m.index! + m[0].length])
  return out
}

export function splitTags(s: string): Seg[] {
  if (!/<[A-Za-z]/.test(s)) return [{ t: 'text', s }]
  const code = codeRanges(s)
  const inCode = (i: number) => code.some(([a, b]) => i >= a && i < b)
  const out: Seg[] = []
  let at = 0
  OPEN.lastIndex = 0
  for (let m = OPEN.exec(s); m; m = OPEN.exec(s)) {
    const name = m[1]
    if (HTML.has(name.toLowerCase()) || inCode(m.index) || m[0].endsWith('/>')) continue
    // its close, counting tags of the same name opened inside it
    const re = new RegExp(`<(/?)${name.replace(/[.]/g, '\\.')}(?:\\s[^<>]*)?>`, 'g')
    re.lastIndex = m.index + m[0].length
    let depth = 1, end = -1, bodyEnd = -1
    for (let x = re.exec(s); x; x = re.exec(s)) {
      if (inCode(x.index)) continue
      depth += x[1] ? -1 : 1
      if (!depth) { bodyEnd = x.index; end = x.index + x[0].length; break }
    }
    if (end < 0) continue                                  // never closed: plain text
    if (m.index > at) out.push({ t: 'text', s: s.slice(at, m.index) })
    out.push({ t: 'tag', name, attrs: (m[2] ?? '').trim(), body: s.slice(m.index + m[0].length, bodyEnd).replace(/^\n+|\s+$/g, '') })
    at = end
    OPEN.lastIndex = end
  }
  if (at < s.length) out.push({ t: 'text', s: s.slice(at) })
  return out.filter(x => x.t === 'tag' || x.s.trim())
}
