// An equation in a PDF page as LaTeX, on request (the </> on an equation): MinerU (`mineru-kit`, local)
// reads the page, ~5 s, and gives each equation's box and LaTeX; the one asked for is the one whose box
// overlaps it most. A page is read once (kept under the store's home); nothing leaves the machine.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

export interface Eq { box: [number, number, number, number]; latex: string }   // x, y, w, h as fractions of the page

const bin = () => {
  const ps = (process.env.PATH ?? '').split(':').map(d => join(d, 'mineru-kit')).concat(join(homedir(), '.local/bin/mineru-kit'))
  return ps.find(p => existsSync(p)) ?? null
}

/** MinerU's spacing ("\mathcal {L} _ {i}") tightened. */
export const tidy = (s: string) => s.replace(/\s+(?=[{}_^])/g, '').replace(/(?<=[{_^])\s+/g, '').replace(/\s+/g, ' ').trim()

/** A page as MinerU reads it: its equations (boxes, LaTeX), and all of it as markdown (text, $inline$ and
 *  $$display$$ math, headings), for copying the page. */
export interface PageRead { eqs: Eq[]; md: string }

/** The page's blocks as markdown, in MinerU's reading order. */
export function pageMarkdown(d: any): string {
  const eq = (x: unknown) => tidy(String(x ?? ''))
  const span = (x: any): string => /inline/.test(x?.type ?? '') ? `$${eq(x.content)}$`
    : /equation/.test(x?.type ?? '') ? `\n$$\n${eq(x.content)}\n$$\n` : String(x?.content ?? '')
  const block = (b: any): string => {
    if (!b || typeof b !== 'object' || /page_number|header|footer|discarded/.test(b.type ?? '')) return ''
    // a display equation: its LaTeX as the block's content
    if (/equation/.test(b.type ?? '') && typeof b.content === 'string') return `$$\n${eq(b.content)}\n$$`
    const spans = Array.isArray(b.content) ? b.content : (b.lines ?? []).flatMap((l: any) => l.spans ?? [])
    if (!spans.length && Array.isArray(b.blocks)) return b.blocks.map(block).filter(Boolean).join('\n\n')
    const text = spans.map(span).join(' ').replace(/[ \t]+/g, ' ').replace(/(\w)- (\w)/g, '$1$2').replace(/ *\n */g, '\n').trim()
    if (!text) return ''
    if (/equation/.test(b.type ?? '')) return text.startsWith('$$') ? text : `$$\n${text}\n$$`
    if (b.type === 'doc_title') return `# ${text}`
    if (/title/.test(b.type ?? '')) return `${'#'.repeat(Math.min(6, Math.max(2, Number(b.level) || 2)))} ${text}`
    return text
  }
  return (d.pages ?? []).map((p: any) => (p.para_blocks ?? p.blocks ?? p.preproc_blocks ?? []).map(block).filter(Boolean).join('\n\n')).join('\n\n').trim()
}

export const pageEquations = (home: string, pdf: string, page: number): Promise<Eq[]> => readPage(home, pdf, page).then(r => r.eqs)

const running = new Map<string, Promise<PageRead>>()
export function readPage(home: string, pdf: string, page: number): Promise<PageRead> {
  const st = statSync(pdf)
  const key = createHash('sha1').update(`${pdf}|${st.mtimeMs}|${st.size}`).digest('hex').slice(0, 16) + `-p${page}`
  const dir = join(home, 'eqocr'), file = join(dir, `${key}.v3.json`)
  if (existsSync(file)) return Promise.resolve(JSON.parse(readFileSync(file, 'utf8')))
  let r = running.get(key)
  if (r) return r
  r = new Promise<PageRead>((ok, bad) => {
    const mk = bin()
    if (!mk) return bad(new Error('Copying an equation as LaTeX needs MinerU: pip install mineru-kit (it runs locally)'))
    const out = mkdtempSync(join(tmpdir(), 'pt-eq-'))
    execFile(mk, ['parse', pdf, '-o', out, '-p', String(page), '-f', 'middle_json'], { timeout: 180_000, maxBuffer: 16 << 20 }, (err, _o, stderr) => {
      try {
        const j = readdirSync(out).find(f => f.endsWith('.json'))
        if (err || !j) throw new Error(`MinerU could not read the page${stderr ? `: ${String(stderr).trim().split('\n').pop()}` : ''}`)
        const d = JSON.parse(readFileSync(join(out, j), 'utf8'))
        const eqs: Eq[] = []
        const walk = (b: any) => {
          if (!b || typeof b !== 'object') return
          if (/equation/.test(b.type ?? '') && typeof b.content === 'string' && Array.isArray(b.bbox)) {
            const [x0, y0, x1, y1] = b.bbox as number[]
            eqs.push({ box: [x0, y0, x1 - x0, y1 - y0], latex: tidy(b.content) })
          }
          for (const k of ['blocks', 'lines', 'spans']) if (Array.isArray(b[k])) b[k].forEach(walk)
        }
        for (const p of d.pages ?? []) (p.blocks ?? []).forEach(walk)
        const read: PageRead = { eqs, md: pageMarkdown(d) }
        mkdirSync(dir, { recursive: true })
        writeFileSync(file, JSON.stringify(read))
        ok(read)
      } catch (e) { bad(e) } finally { rmSync(out, { recursive: true, force: true }); running.delete(key) }
    })
  })
  running.set(key, r)
  return r
}

/** The equation of `eqs` that is the one at `box` (most overlap; else the nearest by height on the page). */
export function match(eqs: Eq[], box: [number, number, number, number]): Eq | undefined {
  const [x, y, w, h] = box
  let best: Eq | undefined, bs = 0
  for (const e of eqs) {
    const [ex, ey, ew, eh] = e.box
    const ix = Math.max(0, Math.min(x + w, ex + ew) - Math.max(x, ex)), iy = Math.max(0, Math.min(y + h, ey + eh) - Math.max(y, ey))
    const s = (ix * iy) / Math.min(w * h, ew * eh || 1)
    if (s > bs) { bs = s; best = e }
  }
  if (best && bs > 0.2) return best
  const cy = y + h / 2
  const near = eqs.map(e => ({ e, d: Math.abs(e.box[1] + e.box[3] / 2 - cy) })).sort((a, b) => a.d - b.d)[0]
  return near && near.d < Math.max(0.02, h) ? near.e : undefined
}
