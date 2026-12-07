// A demo store for the README's screenshots: made-up research chats (branches, a fork to another
// model, an asked and a noted passage, equations, a plot, a markdown file) and two PDFs (a paper and
// slides). Usage: node docs/demo/make-demo.ts <store dir> <documents dir>
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Store, ulid, type Block, type Node } from '../../packages/core/src/mod.ts'
import { importDoc } from '../../packages/cli/src/docs.ts'

const [home, docsDir] = process.argv.slice(2)
if (!home || !docsDir) throw new Error('usage: make-demo.ts <store dir> <documents dir>')
rmSync(home, { recursive: true, force: true }); rmSync(docsDir, { recursive: true, force: true })
mkdirSync(docsDir, { recursive: true })
const store = new Store(home)
const CWD = '/Users/demo/research'

// ---- chats ---------------------------------------------------------------------------------------
type Msg = { u: string; a: (string | Block)[]; model?: string; min: number; kids?: Msg[]; sticky?: { quote: string; kind: 'ask' | 'note' }; note?: boolean }
let seq = 0
function chat(title: string, cwd: string, day: string, turns: Msg[]) {
  const id = `pt_demo${++seq}`
  const t0 = Date.parse(`${day}T09:00:00Z`)
  store.append(id, [{ e: 'tree', tree: { id, adapter: 'prompt-tree', created: new Date(t0).toISOString() } },
    { e: 'meta', id, ts: new Date(t0).toISOString(), set: { title, cwd } }])
  const write = (ms: Msg[], parent: string | null) => {
    let p = parent
    for (const m of ms) {
      const ts = new Date(t0 + m.min * 60_000).toISOString(), ts2 = new Date(t0 + m.min * 60_000 + 40_000).toISOString()
      const u: Node = { id: ulid(ts, `${id}u${m.min}${m.u}`), parents: p ? [p] : [], ts, kind: 'message', role: 'user', actor: { provider: 'user', ...(m.note ? { agent: 'editor' } : {}) },
        content: [{ t: 'text', md: m.u }], source: { adapter: 'prompt-tree', uri: 'demo' }, ...(m.sticky ? { meta: { sticky: m.sticky } } : {}) }
      const model = m.model ?? 'claude-opus-5-5'
      const a: Node = { id: ulid(ts2, `${id}a${m.min}${m.u}`), parents: [u.id], ts: ts2, kind: 'message', role: 'assistant',
        actor: { provider: model.includes('/') ? model.split('/')[0] : 'anthropic', model },
        content: m.a.map(x => (typeof x === 'string' ? { t: 'text', md: x } : x)), source: { adapter: 'prompt-tree', uri: 'demo' } }
      if (m.note) { store.append(id, [{ e: 'node', node: u }]); continue }
      store.append(id, [{ e: 'node', node: u }, { e: 'node', node: a }])
      for (const k of m.kids ?? []) write([k], a.id)       // each a branch of its own
      p = a.id
    }
  }
  write(turns, null)
}

// a bifurcation diagram of the logistic map, as SVG
function bifurcation(): Block {
  const W = 640, H = 380, pts: string[] = []
  for (let i = 0; i < 640; i++) {
    const r = 2.8 + (1.2 * i) / W
    let x = 0.5
    for (let k = 0; k < 300; k++) x = r * x * (1 - x)
    for (let k = 0; k < 60; k++) { x = r * x * (1 - x); pts.push(`M${i},${(H - 30 - x * (H - 50)).toFixed(1)}h1`) }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#fff"/>`
    + `<path d="${pts.join('')}" stroke="#2f6fde" stroke-width="1" stroke-opacity=".55"/>`
    + `<text x="12" y="${H - 8}" font-family="Helvetica" font-size="13" fill="#555">r = 2.8</text><text x="${W - 60}" y="${H - 8}" font-family="Helvetica" font-size="13" fill="#555">r = 4.0</text>`
    + `<text x="12" y="20" font-family="Helvetica" font-size="14" fill="#222">logistic map: x_{n+1} = r x_n (1 − x_n)</text></svg>`
  return { t: 'image', blob: store.putBlob(svg), mime: 'image/svg+xml' }
}
const mdFile = (path: string, content: string): Block => ({ t: 'tool_use', name: 'Write', id: `w${++seq}`, input: { file_path: path, content } })

chat('Energy landscapes for protein design', `${CWD}/proteins`, '2026-12-01', [
  { min: 0, u: 'How do I write the folding problem as an optimisation I could hand to an annealer?',
    a: ['Treat each residue position as choosing one rotamer. With binary variables $x_{i,a}$ (position $i$ takes rotamer $a$), the energy is a quadratic form:',
      '$$E(x) = \\sum_{i,a} h_{i,a}\\, x_{i,a} + \\sum_{(i,a)<(j,b)} J_{ia,jb}\\, x_{i,a} x_{j,b}$$',
      'One-hot constraints become penalties, $\\lambda \\sum_i \\big(1 - \\sum_a x_{i,a}\\big)^2$, which keeps it a QUBO.'] },
  { min: 14, u: 'How big does the penalty weight λ have to be?',
    a: ['Large enough that breaking a constraint never pays: $\\lambda > \\max_{i} \\sum_{a} |h_{i,a}| + \\sum_{j,b} |J_{ia,jb}|$ is safe but loose.',
      'In practice start near the largest single pairwise term and raise it until sampled states stop violating the one-hot rule; too large a $\\lambda$ flattens the landscape and the annealer finds poor minima.'],
    kids: [
      { min: 31, model: 'ollama/qwen3:8b', u: 'Give me a second opinion on the penalty weight.',
        a: ['A common heuristic is $\\lambda \\approx 1.5\\,\\max|J|$, then tune on a held-out set of small proteins.'] },
      { min: 35, u: 'Compare to the gradient picture', sticky: { quote: 'flattens the landscape and the annealer finds poor minima', kind: 'ask' },
        a: ['With a large penalty the feasible states sit in narrow wells separated by walls of height $\\sim\\lambda$; transverse-field annealing then has to tunnel through them, and its gap closes.'] },
    ] },
  { min: 42, u: 'Now sketch the Ising form for the D-Wave sampler.',
    a: ['Substitute $x = (1 + s)/2$ with spins $s \\in \\{-1, 1\\}$:', '$$H(s) = \\sum_i h_i s_i + \\sum_{i<j} J_{ij} s_i s_j + \\text{const}$$',
      'Embed the logical graph in the hardware graph with chains of ferromagnetically coupled qubits; chain strength plays the role $\\lambda$ played above.'] },
  { min: 60, u: 'Write this up as notes for the group.',
    a: [mdFile(`${CWD}/proteins/qubo-notes.md`, '# Rotamer QUBO\n\n- one binary per (position, rotamer)\n- one-hot penalty $\\lambda$\n- Ising form via $x = (1+s)/2$\n\n## Open questions\n\n1. Chain strength vs. $\\lambda$\n2. Benchmarks on small domains'),
      'Wrote `qubo-notes.md`: the formulation, the penalty, the Ising map and two open questions.'] },
  { min: 70, u: 'What should the first benchmark be?', a: ['Start with a 20-residue miniprotein such as Trp-cage, where exhaustive search still gives the exact optimum to compare against.'] },
])

chat('Chaos in the logistic map', `${CWD}/dynamics`, '2026-12-01', [
  { min: 20, u: 'Plot the bifurcation diagram of the logistic map from r = 2.8 to 4.',
    a: ['Here it is. Period doubling starts at $r_1 = 3$ and the cascade accumulates at $r_\\infty \\approx 3.5699$:', bifurcation()] },
  { min: 33, u: 'Where does the period-3 window open?',
    a: ['At $r = 1 + \\sqrt{8} \\approx 3.8284$, by a saddle-node bifurcation of $f^3$; just below it the orbit shows intermittency.'],
    kids: [{ min: 40, note: true, a: [], u: 'Check this with a cobweb plot of $f^3$ near the tangency.', sticky: { quote: 'just below it the orbit shows intermittency', kind: 'note' } }] },
  { min: 47, u: 'Estimate the Feigenbaum constant from the first few doublings.',
    a: ['$$\\delta = \\lim_{n\\to\\infty} \\frac{r_n - r_{n-1}}{r_{n+1} - r_n} \\approx 4.669$$', 'From $r_1 = 3$, $r_2 = 3.4495$, $r_3 = 3.5441$ the first ratio is already $4.75$.'] },
  { min: 66, u: 'And the Lyapunov exponent at r = 4?', a: ['Exactly $\\lambda = \\ln 2$: the map is conjugate to the tent map, which doubles distances.'] },
])

chat('Reading list: retrieval for long context', `${CWD}/papers`, '2026-12-01', [
  { min: 8, u: 'Which papers should I read first on retrieval versus long context windows?',
    a: ['Three to start: one on lost-in-the-middle effects, one comparing retrieval with long-context models on the same tasks, and one on learned retrievers. I can make a reading order.'] },
  { min: 25, model: 'ollama/gemma3:12b', u: 'Summarise the trade-off in two sentences.',
    a: ['Long windows avoid retrieval errors but pay attention cost and lose detail in the middle. Retrieval is cheap and precise when the query names what it needs, and weak when it does not.'] },
  { min: 52, u: 'Turn that into a table.', a: ['| | long context | retrieval |\n|---|---|---|\n| cost | quadratic attention | index + small window |\n| failure | middle of the window | missed passages |\n| best for | whole-document reasoning | lookup |'] },
])

chat('Notebook: kernel density bandwidth', `${CWD}/stats`, '2026-11-30', [
  { min: 0, u: 'What bandwidth rule should I use for a bimodal sample?',
    a: ["Silverman's rule $h = 0.9\\,\\min(\\hat\\sigma, \\mathrm{IQR}/1.34)\\, n^{-1/5}$ oversmooths bimodal data; prefer least-squares cross-validation or the Sheather–Jones plug-in."] },
  { min: 18, u: 'Show the cross-validation objective.', a: ['$$\\mathrm{LSCV}(h) = \\int \\hat f_h^2 - \\frac{2}{n} \\sum_i \\hat f_{h,-i}(x_i)$$'] },
])

// ---- documents: a paper (portrait) and slides (landscape), written as minimal PDFs ----------------
function pdf(pages: { w: number; h: number; ops: string }[]): Buffer {
  const objs: string[] = []
  const add = (s: string) => { objs.push(s); return objs.length }
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>')
  const kids: number[] = []
  const pagesId = objs.length + 1 + pages.length * 2
  for (const p of pages) {
    const c = add(`<< /Length ${Buffer.byteLength(p.ops)} >>\nstream\n${p.ops}\nendstream`)
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${p.w} ${p.h}] /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> >> /Contents ${c} 0 R >>`))
  }
  add(`<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`)
  const cat = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`)
  let out = '%PDF-1.4\n'
  const offs: number[] = []
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const x = Buffer.byteLength(out)
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${x}\n%%EOF\n`
  return Buffer.from(out)
}
const esc = (s: string) => s.replace(/[\\()]/g, m => `\\${m}`)
const text = (x: number, y: number, size: number, s: string, f = 'F1') => `BT /${f} ${size} Tf ${x} ${y} Td (${esc(s)}) Tj ET\n`
const para = (x: number, y: number, size: number, lines: string[]) => lines.map((l, i) => text(x, y - i * size * 1.45, size, l)).join('')

const lorem = [
  'Protein design asks for a sequence that folds into a chosen structure. Fixing the backbone and',
  'choosing a rotamer at each position turns the search into a quadratic binary optimisation whose',
  'pairwise terms come from a physics-based energy function. Exhaustive search is exponential in the',
  'number of positions, and classical heuristics such as simulated annealing or dead-end elimination',
  'scale only as far as the energy landscape is smooth. We map the problem to an Ising model and',
  'compare a quantum annealer with a spiking neuromorphic sampler on miniproteins of 10 to 40 residues.',
]
const paper = pdf([1, 2, 3].map(n => ({
  w: 612, h: 792, ops: (n === 1
    ? text(72, 700, 20, 'Rotamer Packing as an Ising Problem', 'F2') + text(72, 674, 11, 'A. Researcher, B. Collaborator') + text(72, 630, 12, 'Abstract', 'F2') + para(72, 610, 10.5, lorem)
      + text(72, 500, 12, '1  Introduction', 'F2') + para(72, 480, 10.5, [...lorem].reverse())
    : n === 2
      ? text(72, 720, 12, '2  Formulation', 'F2') + para(72, 700, 10.5, lorem) + text(170, 590, 13, 'E(x) = sum h_i x_i + sum J_ij x_i x_j') + text(72, 540, 12, '3  Penalties', 'F2') + para(72, 520, 10.5, lorem.slice(2))
      : text(72, 720, 12, '4  Results', 'F2') + '0.6 0.6 0.6 RG 1 w 120 470 m 120 680 l 540 470 m 120 470 l S 0.18 0.44 0.87 RG 2 w 130 640 m 200 600 l 270 560 l 340 545 l 410 520 l 480 505 l 530 500 l S\n'
        + text(250, 450, 10, 'Figure 1: energy gap vs. residues') + para(72, 410, 10.5, lorem.slice(0, 4)))
    + text(300, 40, 9, String(n)),
})))
const slides = pdf([
  ['Designing Proteins with Annealers', 'Group meeting, December 2026'],
  ['Why rotamers?', '- fixed backbone, discrete side chains', '- energy is pairwise', '- exactly a QUBO'],
  ['Results so far', '- Trp-cage: exact optimum found', '- 40 residues: within 2% of the best known', '- chains break above 3,000 qubits'],
].map(([h, ...ls], n) => ({
  w: 960, h: 540, ops: `0.13 0.25 0.45 rg 0 ${n ? 470 : 0} 960 ${n ? 70 : 540} re f\n1 1 1 rg\n`
    + (n ? text(48, 492, 30, h, 'F2') + '0.1 0.1 0.1 rg\n' + para(64, 400, 24, ls) : text(80, 300, 40, h, 'F2') + text(80, 250, 22, ls[0])),
})))
const pPaper = join(docsDir, 'rotamer-ising.pdf'), pSlides = join(docsDir, 'group-meeting.pdf')
writeFileSync(pPaper, paper); writeFileSync(pSlides, slides)
const pText = (s: string) => s.replace(/\\\(/g, '(').replace(/\\\)/g, ')')
importDoc(store, pPaper, [pText(`Rotamer Packing as an Ising Problem\nAbstract\n${lorem.join(' ')}`), `2 Formulation\n${lorem.join(' ')}`, `4 Results\n${lorem.slice(0, 4).join(' ')}`],
  'Rotamer Packing as an Ising Problem', [792 / 612, 792 / 612, 792 / 612])
importDoc(store, pSlides, ['Designing Proteins with Annealers', 'Why rotamers?', 'Results so far'], 'Group meeting slides', [0.5625, 0.5625, 0.5625])
console.log(`demo store in ${home}, PDFs in ${docsDir}`)
