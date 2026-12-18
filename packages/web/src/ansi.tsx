// Terminal colours (ANSI SGR: bold, dim, italic, underline, 16, 256 and 24-bit colours) as spans, for a
// shell's prompt and its commands' output. Other escape sequences are dropped.
import type { CSSProperties, ReactNode } from 'react'

const BASE = ['#3b3b3b', '#ff6b5e', '#5fd75f', '#e5c75a', '#6b9cff', '#d77cd7', '#4fc8d0', '#d0d0d0',
  '#7a7a7a', '#ff8a80', '#7ff07f', '#f5e36b', '#8fb4ff', '#f09af0', '#6fe8f0', '#ffffff']
const cube = [0, 95, 135, 175, 215, 255]
function c256(n: number): string {
  if (n < 16) return BASE[n]
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})` }
  const i = n - 16
  return `rgb(${cube[Math.floor(i / 36)]},${cube[Math.floor(i / 6) % 6]},${cube[i % 6]})`
}

interface St { fg?: string; bg?: string; b?: boolean; d?: boolean; i?: boolean; u?: boolean }
function apply(st: St, codes: number[]): St {
  const s = { ...st }
  for (let k = 0; k < codes.length; k++) {
    const c = codes[k]
    if (c === 0) { for (const x of Object.keys(s)) delete s[x as keyof St] }
    else if (c === 1) s.b = true
    else if (c === 2) s.d = true
    else if (c === 3) s.i = true
    else if (c === 4) s.u = true
    else if (c === 22) { s.b = false; s.d = false }
    else if (c === 23) s.i = false
    else if (c === 24) s.u = false
    else if (c >= 30 && c <= 37) s.fg = BASE[c - 30]
    else if (c >= 90 && c <= 97) s.fg = BASE[c - 82]
    else if (c >= 40 && c <= 47) s.bg = BASE[c - 40]
    else if (c >= 100 && c <= 107) s.bg = BASE[c - 92]
    else if (c === 39) s.fg = undefined
    else if (c === 49) s.bg = undefined
    else if ((c === 38 || c === 48) && codes[k + 1] === 5) { const v = c256(codes[k + 2] ?? 0); if (c === 38) s.fg = v; else s.bg = v; k += 2 }
    else if ((c === 38 || c === 48) && codes[k + 1] === 2) { const v = `rgb(${codes[k + 2] ?? 0},${codes[k + 3] ?? 0},${codes[k + 4] ?? 0})`; if (c === 38) s.fg = v; else s.bg = v; k += 4 }
  }
  return s
}

/** Has it any escape sequences (else it is drawn as plain text)? */
export const hasAnsi = (t: string) => t.includes('\x1b')
/** The text without its escape sequences. */
export const stripAnsi = (t: string) => t.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-z]|\x1b[()][A-Z0-9]|\x1b./g, '')

export function Ansi({ text }: { text: string }) {
  if (!hasAnsi(text)) return <>{text}</>
  const out: ReactNode[] = []
  let st: St = {}, k = 0
  const re = /\x1b\[([0-9;]*)m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-z]|\x1b[()][A-Z0-9]|\x1b./g
  let last = 0
  const push = (s: string) => {
    if (!s) return
    const css: CSSProperties = { color: st.fg, background: st.bg, fontWeight: st.b ? 700 : undefined, opacity: st.d ? 0.7 : undefined, fontStyle: st.i ? 'italic' : undefined, textDecoration: st.u ? 'underline' : undefined }
    out.push(Object.values(css).some(v => v !== undefined) ? <span key={k++} style={css}>{s}</span> : s)
  }
  for (let m = re.exec(text); m; m = re.exec(text)) {
    push(text.slice(last, m.index)); last = m.index + m[0].length
    if (m[1] !== undefined) st = apply(st, m[1] === '' ? [0] : m[1].split(';').map(Number))
  }
  push(text.slice(last))
  return <>{out}</>
}

/** A shell's prompt: lines above the last (a two-line prompt) on their own, the last one inline before
 *  the command. None: `$ `. */
export function ShellPrompt({ text }: { text?: string | null }) {
  const lines = (text || '$ ').split('\n'), lastLine = lines.pop()!
  return <>
    {lines.length > 0 && <span className="sh-phead"><Ansi text={lines.join('\n')} /></span>}
    <span className="sh-p"><Ansi text={lastLine} /></span>
  </>
}
