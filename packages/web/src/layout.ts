// A PDF page's layout, found from what pdf.js reads of it (its text with fonts and places, and its
// drawing operations): the figures, tables and display equations on it, as boxes, and its first line of
// text. Heuristics, made for papers: a figure is the drawing next to a "Figure n" caption (else a large
// drawing of its own), a table what lies between a "Table n" caption and the prose; an equation a line
// set mostly in math fonts, or ending in an equation number. No model, ~20 ms a page. Pure: runs in the
// browser and in node (tests).

export interface Region { k: 'figure' | 'table' | 'eq'; x: number; y: number; w: number; h: number }   // fractions of the page, from its top left
export interface PageLayout {
  v: number
  /** the page's size in points */
  pw: number; ph: number
  regions: Region[]
  /** the first line of its text (running heads and page numbers skipped) */
  line: string
  /** section headings that start on it */
  heads?: string[]
  /** no text layer (a scan): keep the page itself as its preview */
  scan?: boolean
}
export const LAYOUT_V = 2

interface TextItem { str: string; transform: number[]; width: number; height: number; fontName: string }
interface Box { x0: number; y0: number; x1: number; y1: number }        // points, y down from the page top
interface Seg extends Box { text: string; size: number; math: number; den: number; words: number; neutral: boolean; bold: boolean }
interface Gfx extends Box { img: boolean; n: number }

const MATH_FONT = /CMMI|CMSY|CMEX|CMBSY|CMMIB|MSBM|MSAM|EUFM|EUSM|EUEX|Math|STIX|Symbol|MTSY|MTMI|MTEX|RMTMI|TXSY|TXMI|TXEX|txsy|txmi|PXSY|PXMI|pxsy|pxmi|LMMathItalic|LMMathSymbols|rsfs|esint|wasy|NimbusRomNo9L-ReguItal(?=x)/i
const MATH_CHAR = /[=+−×·÷±∓∑∏∫∮∂∇√∞≤≥≈≠≡∼≃∝∈∉⊂⊆⊃⊇∪∩∧∨¬∀∃→←↔⇒⇔↦⟨⟩‖∥⊗⊕⊙†∗Α-ωϑϕϵ∀-⋿←-⇿⟨-⟯\u{1d400}-\u{1d7ff}]/u
const BOLD = /Bold|CMBX|Semibold|Black|Heavy|Medi/i
const CAPTION = /^\s*(Figure|Fig\.?|FIGURE|FIG\.?|Table|TABLE|Tab\.|Algorithm|ALGORITHM)\s*(S?\d+[a-z]?|[IVX]+)\s*([.:|—–-]|$)/
const EQNUM = /^\(\s*[A-Z]?\d+(\.\d+)*[a-z]?\s*\)$/
// words set in roman inside a display are operator names (min, log, diag …) or a few joining words
const OPNAME = /^(min|max|arg|argmin|argmax|log|ln|exp|sin|cos|tan|tanh|sinh|cosh|det|diag|tr|Tr|lim|sup|inf|Pr|var|Var|cov|Cov|softmax|sign|sgn|rank|span|dim|ker|mod|deg|const|erf|if|for|and|or|otherwise|where|with|s\.t|st|subject|to|all|any|some|of|in)$/i
const HEAD = /^((\d+(\.\d+)*\.?)|([IVX]+\.))\s*\p{Lu}/u

type M = number[]
const mul = (a: M, b: M): M => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]
const apply = (m: M, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
const union = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) })
const area = (b: Box) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0)
const xOver = (a: Box, b: Box) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
const inter = (a: Box, b: Box) => Math.max(0, xOver(a, b)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))

/** Read a page (a pdf.js PDFPageProxy) and find its layout. `OPS` is pdf.js's operator table. */
export async function extractPage(page: any, OPS: Record<string, number>): Promise<PageLayout> {
  const [tc, ol] = await Promise.all([page.getTextContent(), page.getOperatorList()])
  const fonts = new Map<string, string>()
  for (const it of tc.items as TextItem[]) {
    if (!it.fontName || fonts.has(it.fontName)) continue
    let name = ''
    try { if (page.commonObjs.has(it.fontName)) name = page.commonObjs.get(it.fontName)?.name ?? '' } catch { /* not loaded */ }
    fonts.set(it.fontName, name)
  }
  return analyze(page.view as number[], tc.items as TextItem[], fonts, ol.fnArray, ol.argsArray, OPS)
}

export function analyze(view: number[], items: TextItem[], fonts: Map<string, string>, fn: number[], args: any[], OPS: Record<string, number>): PageLayout {
  const [vx0, vy0, vx1, vy1] = view
  const W = vx1 - vx0, H = vy1 - vy0
  const toTop = (x: number, y: number) => [x - vx0, vy1 - y]      // user space → points from the top left

  // ---- drawing: images and paths, with their boxes ----------------------------------------------
  const gfx: Gfx[] = []
  let ctm: M = [1, 0, 0, 1, 0, 0]
  const stack: M[] = []
  const addBox = (m: M, x0: number, y0: number, x1: number, y1: number, img: boolean) => {
    const ps = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)].map(([x, y]) => toTop(x, y))
    const b = { x0: Math.min(...ps.map(p => p[0])), y0: Math.min(...ps.map(p => p[1])), x1: Math.max(...ps.map(p => p[0])), y1: Math.max(...ps.map(p => p[1])) }
    if (b.x1 < 0 || b.y1 < 0 || b.x0 > W || b.y0 > H) return
    if (area(b) > 0.6 * W * H && !img) return                   // a page-sized background
    gfx.push({ x0: Math.max(0, b.x0), y0: Math.max(0, b.y0), x1: Math.min(W, b.x1), y1: Math.min(H, b.y1), img, n: 1 })
  }
  const IMG = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintSolidColorImageMask, OPS.paintImageXObjectRepeat].filter(x => x !== undefined))
  for (let i = 0; i < fn.length; i++) {
    const op = fn[i], a = args[i]
    if (op === OPS.save) stack.push(ctm)
    else if (op === OPS.restore) ctm = stack.pop() ?? ctm
    else if (op === OPS.transform) ctm = mul(ctm, a)
    else if (op === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a?.[0]) ctm = mul(ctm, a[0]) }
    else if (op === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm
    else if (IMG.has(op)) addBox(ctm, 0, 0, 1, 1, true)
    else if (op === OPS.constructPath) {
      const [pop, , mm] = a ?? []
      if (pop === OPS.endPath || !mm || !isFinite(mm[0])) continue   // a clip, not drawn
      addBox(ctm, mm[0], mm[1], mm[2], mm[3], false)
    }
  }

  // ---- text: segments (runs on one baseline, split at wide gaps) --------------------------------
  type It = { x0: number; x1: number; base: number; size: number; str: string; font: string }
  const its: It[] = []
  for (const it of items) {
    if (!it.str || !it.str.trim() || !it.transform) continue
    const [, , c, d, e, f] = it.transform
    const size = Math.hypot(c, d) || it.height || 1
    const [x, base] = toTop(e, f)
    its.push({ x0: x, x1: x + (it.width || size * it.str.length * 0.5), base, size, str: it.str, font: fonts.get(it.fontName) ?? '' })
  }
  its.sort((a, b) => a.base - b.base || a.x0 - b.x0)
  const lines: It[][] = []
  for (const it of its) {
    const l = lines[lines.length - 1]
    if (l && Math.abs(l[0].base - it.base) < 0.3 * Math.min(l[0].size, it.size)) l.push(it); else lines.push([it])
  }
  const segs: Seg[] = []
  for (const l of lines) {
    l.sort((a, b) => a.x0 - b.x0)
    let cur: It[] = []
    const flush = () => {
      if (!cur.length) return
      const size = Math.max(...cur.map(c => c.size))
      let math = 0, den = 0, bold = 0, tot = 0, words = 0
      for (const c of cur) {
        const mf = MATH_FONT.test(c.font), chars = [...c.str.replace(/\s/g, '')]
        tot += chars.length
        if (BOLD.test(c.font)) bold += chars.length
        if (!mf) for (const w of c.str.match(/\p{L}{2,}/gu) ?? []) if (!OPNAME.test(w)) words++
        for (const ch of chars) {
          const sym = MATH_CHAR.test(ch), letter = /\p{L}/u.test(ch)
          if (!sym && !letter) continue
          den++
          if (mf || sym) math++
        }
      }
      segs.push({ x0: cur[0].x0, x1: Math.max(...cur.map(c => c.x1)), y0: Math.min(...cur.map(c => c.base - c.size * 0.8)), y1: Math.max(...cur.map(c => c.base + c.size * 0.22)),
        text: cur.map((c, i) => (i && c.x0 - cur[i - 1].x1 > c.size * 0.18 ? ' ' : '') + c.str).join('').replace(/\s+/g, ' ').trim(), size, math: den ? math / den : 0, den, words, neutral: den === 0, bold: bold > tot * 0.6 })
      cur = []
    }
    for (const it of l) {
      const last = cur[cur.length - 1]
      if (last && it.x0 - last.x1 > Math.max(1.2 * Math.max(it.size, last.size), 9)) flush()
      cur.push(it)
    }
    flush()
  }
  const chars = segs.reduce((n, s) => n + s.text.length, 0)
  const scan = chars < 40 && gfx.some(g => g.img && area(g) > 0.5 * W * H)
  // the body text's size: the commonest, by characters
  const bySize = new Map<number, number>()
  for (const s of segs) bySize.set(Math.round(s.size * 2) / 2, (bySize.get(Math.round(s.size * 2) / 2) ?? 0) + s.text.length)
  const body = [...bySize].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10
  // running heads and footers: the top and bottom strips
  const marg = (b: Box) => b.y1 < H * 0.075 || b.y0 > H * 0.93
  const text = segs.filter(s => !marg(s))
  // columns: two when most body lines sit in one half or the other
  const half = (s: Box) => (s.x1 <= W * 0.53 ? 0 : s.x0 >= W * 0.47 ? 1 : -1)
  const bodyish = text.filter(s => Math.abs(s.size - body) < 0.6 && s.text.length > 25)
  const two = bodyish.length > 6 && bodyish.filter(s => half(s) >= 0).length > bodyish.length * 0.7
  const colOf = (b: Box): Box => {
    if (!two) return { x0: 0, y0: 0, x1: W, y1: H }
    const h = half(b)
    return h === 0 ? { x0: 0, y0: 0, x1: W * 0.52, y1: H } : h === 1 ? { x0: W * 0.48, y0: 0, x1: W, y1: H } : { x0: 0, y0: 0, x1: W, y1: H }
  }
  const colW = two ? W * 0.42 : W * 0.75
  // prose: a full line of body text, not math, alone in its column
  const prose = (s: Seg) => Math.abs(s.size - body) < 0.7 && s.text.length >= 40 && s.math < 0.3 && s.x1 - s.x0 > colW * 0.7 && !CAPTION.test(s.text)

  const regions: (Region & { b: Box })[] = []
  const push = (k: Region['k'], b: Box, pad = 3) => {
    const p = { x0: Math.max(0, b.x0 - pad), y0: Math.max(0, b.y0 - pad), x1: Math.min(W, b.x1 + pad), y1: Math.min(H, b.y1 + pad) }
    if (p.x1 - p.x0 < 8 || p.y1 - p.y0 < 6) return
    if (regions.some(r => inter(r.b, p) > 0.5 * Math.min(area(r.b), area(p)))) return
    regions.push({ k, x: p.x0 / W, y: p.y0 / H, w: (p.x1 - p.x0) / W, h: (p.y1 - p.y0) / H, b: p })
  }

  // ---- figures and tables, from their captions ---------------------------------------------------
  const drawn = gfx.filter(g => !marg(g))
  for (const c of text.filter(s => CAPTION.test(s.text))) {
    const k: Region['k'] = /^\s*(Table|TABLE|Tab)/.test(c.text) ? 'table' : 'figure'
    const col = colOf(c)
    const inCol = (b: Box) => xOver(b, col) > (b.x1 - b.x0) * 0.5
    // the span between the caption and the prose above (or below) it, in its column
    const span = (up: boolean): Box | null => {
      const lim = up
        ? Math.max(H * 0.06, ...text.filter(s => s !== c && inCol(s) && prose(s) && s.y1 <= c.y0 + 1).map(s => s.y1))
        : Math.min(H * 0.94, ...text.filter(s => s !== c && inCol(s) && (prose(s) || CAPTION.test(s.text)) && s.y0 >= c.y1 - 1).map(s => s.y0))
      const y0 = up ? lim : c.y1, y1 = up ? c.y0 : lim
      if (y1 - y0 < 14) return null
      const inside = (b: Box) => inCol(b) && b.y0 >= y0 - 2 && b.y1 <= y1 + 2
      const head = (x: Seg) => x.size > body * 1.1 || (HEAD.test(x.text) && x.bold)
      // grown from the caption outwards while what comes next is close (a title or heading beyond a
      // gap is not part of it)
      const els = [...drawn.filter(inside).map(b => ({ b, gr: true, stop: false })),
        ...text.filter(s => s !== c && inside(s) && !CAPTION.test(s.text)).map(b => ({ b, gr: false, stop: head(b) }))]
        .sort((a, b) => (up ? b.b.y1 - a.b.y1 : a.b.y0 - b.b.y0))
      let b: Box | null = null, edge = up ? c.y0 : c.y1, gr = 0
      for (const e of els) {
        const gap = up ? edge - e.b.y1 : e.b.y0 - edge
        if (e.stop || gap > (e.gr ? 3 : 2.2) * body) break
        b = b ? union(b, e.b) : { ...e.b }
        edge = up ? Math.min(edge, e.b.y0) : Math.max(edge, e.b.y1)
        if (e.gr) gr++
      }
      if (!b || (k === 'figure' && !gr)) return null
      return { x0: Math.max(col.x0, b.x0), y0: b.y0, x1: Math.min(col.x1, b.x1), y1: b.y1 }
    }
    const b = k === 'table' ? span(false) ?? span(true) : span(true) ?? span(false)
    if (b && area(b) > 600) push(k, b)
  }
  // a large drawing with no caption near it: a figure too
  const cl: Gfx[] = []
  for (const g of drawn.filter(g => g.x1 - g.x0 > 1.5 || g.y1 - g.y0 > 1.5).sort((a, b) => a.y0 - b.y0)) {
    const near = cl.find(c => g.x0 < c.x1 + 6 && g.x1 > c.x0 - 6 && g.y0 < c.y1 + 6 && g.y1 > c.y0 - 6)
    if (near) Object.assign(near, union(near, g), { img: near.img || g.img, n: near.n + 1 }); else cl.push({ ...g })
  }
  for (const c of cl) if ((c.img && area(c) > 0.02 * W * H && area(c) < 0.7 * W * H) || (c.n >= 12 && area(c) > 0.04 * W * H)) {
    if (regions.some(r => inter(r.b, c) > 0.3 * area(c))) continue
    push('figure', union(c, text.filter(s => inter(s, c) > 0.5 * area(s)).reduce<Box>((a, s) => union(a, s), c)))
  }

  // ---- display equations ---------------------------------------------------------------------
  const inFig = (b: Box) => regions.some(r => inter(r.b, b) > 0.5 * area(b))
  // judged by its whole line in the column: a math run beside words on the same baseline is inline
  // (and a line with words in it, or ending in a colon, is prose with math in it)
  const lineMath = (s: Seg) => {
    let m = 0, d = 0, w = 0
    const on = text.filter(o => Math.abs(o.y1 - s.y1) < body * 0.75 && colOf(o).x0 === colOf(s).x0 && !EQNUM.test(o.text)).sort((a, b) => a.x0 - b.x0)
    for (const o of on) { m += o.math * o.den; d += o.den; w += o.words }
    if (w >= 2 || /:\s*$/.test(on[on.length - 1]?.text ?? '')) return 0
    return d ? m / d : 1
  }
  const cand = text.filter(s => !inFig(s) && !CAPTION.test(s.text) && lineMath(s) >= 0.45 && (EQNUM.test(s.text) || s.neutral || s.math >= 0.45))
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)
  const blocks: { b: Box; segs: Seg[] }[] = []
  for (const s of cand) {
    const blk = blocks.find(k => s.y0 < k.b.y1 + body * 0.9 && s.y1 > k.b.y0 - body * 0.9 && (xOver(k.b, s) > -body * 4 || EQNUM.test(s.text)) && colOf(k.b).x0 === colOf(s).x0)
    if (blk) { blk.b = union(blk.b, s); blk.segs.push(s) } else blocks.push({ b: { ...s }, segs: [s] })
  }
  // blocks begun apart (a sum's limits, then its line) that grew into each other are one
  for (let merged = true; merged; ) {
    merged = false
    for (let i = 0; i < blocks.length && !merged; i++) for (let j = i + 1; j < blocks.length && !merged; j++) {
      const a = blocks[i].b, b = blocks[j].b
      if (b.y0 < a.y1 + body * 0.5 && b.y1 > a.y0 - body * 0.5 && xOver(a, b) > -body * 4 && colOf(a).x0 === colOf(b).x0) {
        blocks[i] = { b: union(a, b), segs: [...blocks[i].segs, ...blocks[j].segs] }; blocks.splice(j, 1); merged = true
      }
    }
  }
  for (const k of blocks) {
    const main = k.segs.filter(s => !EQNUM.test(s.text))
    const mathy = main.filter(s => !s.neutral && s.math >= 0.45).reduce((n, s) => n + s.text.length, 0)
    if (!main.length || mathy < 3) continue
    // a math run inside a line of prose is inline math, not a display: there's prose on its baseline
    if (main.every(s => text.some(o => o !== s && prose(o) && Math.abs(o.y1 - s.y1) < body * 0.4))) continue
    // fraction bars and rules drawn within it
    let b = k.b
    for (const g of drawn) if (g.y1 - g.y0 < 2 && g.y0 > b.y0 - 2 && g.y1 < b.y1 + 2 && g.x0 > b.x0 - body * 2 && g.x1 < b.x1 + body * 2) b = union(b, g)
    push('eq', b, 2)
  }

  // ---- first line, headings -----------------------------------------------------------------
  const order = [...text].sort((a, b) => (two ? half(a) - half(b) : 0) || a.y0 - b.y0 || a.x0 - b.x0)
  const line = (order.find(s => s.text.length > 2 && !/^\d+$/.test(s.text))?.text ?? '').slice(0, 200)
  const heads = text.filter(s => s.text.length < 90 && s.text.length > 3 && HEAD.test(s.text) && (s.size > body * 1.08 || s.bold) && !CAPTION.test(s.text)).map(s => s.text)
  regions.sort((a, b) => (a.k === 'eq' ? 1 : 0) - (b.k === 'eq' ? 1 : 0) || a.y - b.y || a.x - b.x)
  const r4 = (n: number) => Math.round(n * 1e4) / 1e4
  return {
    v: LAYOUT_V, pw: Math.round(W), ph: Math.round(H), line,
    regions: regions.map(({ k, x, y, w, h }) => ({ k, x: r4(x), y: r4(y), w: r4(w), h: r4(h) })),
    ...(heads.length ? { heads } : {}), ...(scan ? { scan } : {}),
  }
}
