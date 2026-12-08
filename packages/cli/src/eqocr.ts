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

const running = new Map<string, Promise<Eq[]>>()
export function pageEquations(home: string, pdf: string, page: number): Promise<Eq[]> {
  const st = statSync(pdf)
  const key = createHash('sha1').update(`${pdf}|${st.mtimeMs}|${st.size}`).digest('hex').slice(0, 16) + `-p${page}`
  const dir = join(home, 'eqocr'), file = join(dir, `${key}.json`)
  if (existsSync(file)) return Promise.resolve(JSON.parse(readFileSync(file, 'utf8')))
  let r = running.get(key)
  if (r) return r
  r = new Promise<Eq[]>((ok, bad) => {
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
        mkdirSync(dir, { recursive: true })
        writeFileSync(file, JSON.stringify(eqs))
        ok(eqs)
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
