// The README's screenshots: drives a headless Chromium (Chrome or Brave) over the DevTools protocol
// against a server on the demo store (make-demo.ts). Usage:
//   node docs/demo/shoot.ts <browser binary> <app url> <out dir> <scratch profile dir>
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [bin, url, out, profile] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const port = 9333
const br = spawn(bin, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' })
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

let ws: WebSocket, id = 0
const waiting = new Map<number, (v: any) => void>()
const send = (method: string, params: object = {}) => new Promise<any>((ok, bad) => {
  const i = ++id
  waiting.set(i, (m: any) => (m.error ? bad(new Error(`${method}: ${m.error.message}`)) : ok(m.result)))
  ws.send(JSON.stringify({ id: i, method, params }))
})
const js = async (expr: string) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.value

async function main() {
  let target: any
  for (let k = 0; k < 50 && !target; k++) {
    await sleep(200)
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t: any) => t.type === 'page') } catch { /* starting */ }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise(r => ws.addEventListener('open', r))
  ws.addEventListener('message', e => { const m = JSON.parse(String(e.data)); waiting.get(m.id)?.(m); waiting.delete(m.id) })
  await send('Page.enable'); await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 880, deviceScaleFactor: 2, mobile: false })

  const load = async (settings: object, extra: Record<string, string> = {}) => {
    await send('Page.navigate', { url })
    await sleep(800)
    await js(`localStorage.clear(); localStorage.setItem('pt.root', ''); localStorage.setItem('prompt-tree.settings', ${JSON.stringify(JSON.stringify(settings))});
      ${Object.entries(extra).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} true`)
    await send('Page.reload'); await sleep(2500)
  }
  const shot = async (name: string, h = 880) => {
    await sleep(900)
    const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1440, height: h, scale: 1 } })
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, 'base64'))
    console.log('wrote', name)
  }
  const key = (k: string) => js(`dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)} })), true`)
  const open = (title: string, mode = 'full') => js(`fetch('/api/graph').then(r => r.json()).then(g => { const t = g.turns.find(t => t.title.startsWith(${JSON.stringify(title)})); window.__ptOpen(t.id, '${mode}'); return !!t })`)
  const type = async (sel: string, text: string) => {
    await js(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    await sleep(1500)
  }

  // the explorer: every chat as a column, fitted
  await load({ cardMeta: true }); await key('f'); await shot('explorer', 500)
  // fuzzy search: matching turns stand out, the rest thin
  await type('.searchbox input', 'penalty'); await shot('search', 500)
  // timeline: chats on the same day, rows by time
  await load({ timeline: true }); await key('f'); await shot('timeline')
  // annotation and a fork: the asked passage, its answer beside it, a branch to another model
  await load({}); await open('How big does'); await sleep(2500)
  await js(`(() => { const r = [...(CSS.highlights.get('pt-ask') ?? [])][0]; const sc = r && r.startContainer.parentElement.closest('.chat-scroll'); if (sc) sc.scrollTop += r.getBoundingClientRect().y - innerHeight * 0.4; return true })()`)
  await shot('annotate')
  // the minimap with visuals
  await load({ railVisuals: true }); await open('Plot the bifurcation'); await sleep(2500); await shot('minimap')
  // half pane: the chat beside the explorer
  await load({}); await open('Estimate the Feigenbaum', 'half'); await sleep(2500); await shot('half')
  // documents (dark mode)
  await load({ dark: true }, { 'prompt-tree.view': 'documents' }); await key('f'); await shot('documents')
  br.kill()
}
main().catch(e => { console.error(e); br.kill(); process.exit(1) })
