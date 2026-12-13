// Dark mode (a setting): every colour in the page's stylesheets is mapped once into an `html.dark`
// copy of its rule, so hardcoded colours need no second, hand-kept palette.
//  - greys: lightness flipped, L' = 1 − 0.87·L (white cards → a raised dark grey, ink → near white,
//    hairlines stay visible);
//  - colours (saturated): pale tints flip to dark tints; inks keep their hue and become lighter, so
//    they read on dark (L' = max(L, flipped, 0.6));
//  - translucent black (shadows) is kept; translucent white (frosted panels) flips with the greys.
// Rules for things that are dark on purpose (the shell) are left alone, and the backdrop is set
// darker than the cards by hand. Images, plots and widgets are not touched; PDF pages are inverted
// (`.pdfpage img`, black text on white → light on dark, hues kept).
const KEEP = /shell|sh-p|sh-exit/
const PAINT = /^(color|background|border|outline|fill|stroke|box-shadow|text-decoration|caret-color|accent-color|--)/
const SHORT = ['background', 'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-color', 'outline', 'text-decoration']
const COLOR = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|\b(?:white|black)\b/gi

type RGBA = [number, number, number, number]
function parse(c: string): RGBA | null {
  const s = c.toLowerCase()
  if (s === 'white') return [255, 255, 255, 1]
  if (s === 'black') return [0, 0, 0, 1]
  if (s[0] === '#') {
    let h = s.slice(1)
    if (h.length === 3 || h.length === 4) h = [...h].map(x => x + x).join('')
    if (h.length !== 6 && h.length !== 8) return null
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16)
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1]
  }
  const m = s.match(/rgba?\(([^)]*)\)/)
  if (!m) return null
  const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number)
  if (p.length < 3 || p.some(isNaN)) return null
  return [p[0], p[1], p[2], p[3] ?? 1]
}

function toHsl([r, g, b]: RGBA): [number, number, number] {
  r /= 255; g /= 255; b /= 255
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2
  if (mx === mn) return [0, 0, l]
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h / 6, s, l]
}
function fromHsl(h: number, s: number, l: number): [number, number, number] {
  if (!s) return [l, l, l].map(x => Math.round(x * 255)) as [number, number, number]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q
  const f = (t: number) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p }
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map(x => Math.round(x * 255)) as [number, number, number]
}

/** One colour, mapped for dark mode. */
export function darken(c: string): string {
  const v = parse(c)
  if (!v) return c
  const [r, g, b, a] = v
  if (a < 1 && r + g + b < 120) return c                       // a shadow
  const [h, s, l] = toHsl(v)
  const flip = 1 - 0.87 * l
  const l2 = s > 0.3 && l < 0.75 ? Math.max(l, flip, 0.6) : flip
  const [R, G, B] = fromHsl(h, s > 0.3 ? s : s * 0.6, l2)
  return a < 1 ? `rgba(${R},${G},${B},${+a.toFixed(3)})` : `rgb(${R},${G},${B})`
}

const scope = (sel: string) => sel.split(',').map(x => {
  x = x.trim()
  if (x === ':root' || x === 'html') return 'html.dark'
  if (x.startsWith('html')) return 'html.dark' + x.slice(4)
  return `html.dark ${x}`
}).join(', ')

function rulesOf(list: CSSRuleList, out: string[]) {
  for (const r of Array.from(list)) {
    if (r instanceof CSSStyleRule) {
      if (KEEP.test(r.selectorText)) continue
      const decl: string[] = []
      for (let i = 0; i < r.style.length; i++) {
        const p = r.style[i], v = r.style.getPropertyValue(p)
        const lit = COLOR.test(v); COLOR.lastIndex = 0
        // colours, and (so the dark copies keep the light rules' order of precedence among
        // themselves) every paint property, whatever its value (none, a variable, inherit)
        if (!lit && !PAINT.test(p)) continue
        decl.push(`${p}: ${v.replace(COLOR, darken)}${r.style.getPropertyPriority(p) ? ' !important' : ''}`)
      }
      // a shorthand holding a variable leaves its longhands empty: copy the shorthand
      for (const p of SHORT) {
        const v = r.style.getPropertyValue(p)
        if (v.includes('var(')) decl.push(`${p}: ${v.replace(COLOR, darken)}${r.style.getPropertyPriority(p) ? ' !important' : ''}`)
      }
      if (decl.length) out.push(`${scope(r.selectorText)} { ${decl.join('; ')} }`)
    } else if (r instanceof CSSMediaRule) {
      const inner: string[] = []
      rulesOf(r.cssRules, inner)
      if (inner.length) out.push(`@media ${r.conditionText} { ${inner.join('\n')} }`)
    }
  }
}

const HAND = `
html.dark { --bg: #121214; color-scheme: dark; }
html.dark .pdfpage canvas, html.dark img.pdfthumb { filter: invert(.92) hue-rotate(180deg); }
html.dark img.pdfthumb { background: transparent; }
html.dark .app.zen .chatview.full, html.dark .app.zen .chatview.half { background: #000; }
/* zen: replies and documents black, as the backdrop; pages fully inverted (white paper → black) */
html.dark .app.zen .chatview .bpart:not(.prompt):not(.bare), html.dark .app.zen .chatview .bpart.page .pdfpage { background: #000; border-color: transparent; }
html.dark .app.zen .chatview .pdfpage canvas { filter: invert(1) hue-rotate(180deg); }
/* previews sit back: darker than the card, a faint edge */
html.dark .card .cvis, html.dark .vimg, html.dark .rvis, html.dark .gitem .cvis { background: #111113; border-color: rgba(255,255,255,.05); }
`

let el: HTMLStyleElement | null = null
let watch: MutationObserver | null = null
function build() {
  const out: string[] = []
  for (const sh of Array.from(document.styleSheets)) {
    if (sh.ownerNode === el) continue
    try { rulesOf(sh.cssRules, out) } catch { /* another origin's sheet */ }
  }
  if (!el) { el = document.createElement('style'); el.id = 'pt-dark' }
  el.textContent = out.join('\n') + HAND
  document.head.appendChild(el)                    // last, so it wins over sheets added since
}

/** Switch the page; the dark rules are built on first use, and again when a stylesheet is added
 *  (the editor injects its own when it first mounts). */
export function setDark(on: boolean) {
  document.documentElement.classList.toggle('dark', on)
  if (!on) { watch?.disconnect(); watch = null; return }
  build()
  let t = 0
  watch ??= new MutationObserver(ms => {
    if (!ms.some(m => [...m.addedNodes].some(n => n !== el && (n.nodeName === 'STYLE' || n.nodeName === 'LINK')))) return
    clearTimeout(t); t = window.setTimeout(build, 30)
  })
  watch.observe(document.head, { childList: true })
}
