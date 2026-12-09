// Pages' thumbnails, drawn here (not in the browser, where pdf.js held up the canvas's main thread): a
// small native renderer (native/pdfthumb.swift, macOS's own PDF engine, compiled once into the store's
// home) kept running, two of them, each answering one page at a time (~15 ms a page); else Ghostscript;
// else none (the browser draws the page itself). Requests are served newest first (the cards on screen
// now), and one whose browser went away (the card scrolled off) before its turn is dropped. Each page
// is drawn once per width and kept (docs.thumbFile).
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { thumbFile } from './docs.ts'

const WIDTHS = [200, 400, 800, 1200]
/** The kept widths: a request is rounded up to one of these. */
export const widthFor = (w: number) => WIDTHS.find(x => x >= w) ?? WIDTHS.at(-1)!

type Engine = 'native' | 'gs' | null
let engine: Promise<Engine> | null = null
const SRC = join(dirname(fileURLToPath(import.meta.url)), 'native', 'pdfthumb.swift')
const which = (b: string) => new Promise<boolean>(ok => execFile('/usr/bin/env', ['which', b], e => ok(!e)))

function findEngine(home: string): Promise<Engine> {
  return engine ??= (async () => {
    const bin = join(home, 'bin', 'pdfthumb-v2')
    if (process.platform === 'darwin' && (existsSync(bin) || (await which('swiftc') && await new Promise<boolean>(ok => {
      mkdirSync(dirname(bin), { recursive: true })
      execFile('swiftc', ['-O', SRC, '-o', bin + '.tmp'], { timeout: 120_000 }, e => { if (!e) renameSync(bin + '.tmp', bin); ok(!e) })
    })))) { helperBin = bin; return 'native' }
    if (await which('gs')) return 'gs'
    return null
  })()
}
let helperBin = ''

interface Job { path: string; page: number; w: number; out: string; ok: () => void; bad: (e: Error) => void; dead: boolean }
const queue: Job[] = []
const workers: { p: ChildProcessWithoutNullStreams; job: Job | null; buf: string }[] = []
const running = new Map<string, Promise<void>>()           // out file → its drawing, shared by requests

function pump(kind: Engine) {
  if (kind === 'native') {
    while (workers.length < 2) {
      const w = { p: spawn(helperBin, [], { stdio: 'pipe' }), job: null as Job | null, buf: '' }
      w.p.stdout.setEncoding('utf8')
      w.p.stdout.on('data', (d: string) => {
        w.buf += d
        let i
        while ((i = w.buf.indexOf('\n')) >= 0) {
          const line = w.buf.slice(0, i); w.buf = w.buf.slice(i + 1)
          const j = w.job; w.job = null
          if (j) { if (line === 'ok') { renameSync(j.out + '.tmp', j.out); j.ok() } else j.bad(new Error(line.replace(/^err /, ''))) }
          pump(kind)
        }
      })
      w.p.on('exit', () => { workers.splice(workers.indexOf(w), 1); w.job?.bad(new Error('the renderer stopped')) })
      w.p.stderr.resume()
      workers.push(w)
    }
    for (const w of workers) {
      if (w.job) continue
      const j = next()
      if (!j) return
      w.job = j
      mkdirSync(dirname(j.out), { recursive: true })
      w.p.stdin.write(`${j.path.replace(/[\t\n]/g, ' ')}\t${j.page}\t${j.w}\t${j.out}.tmp\n`)
    }
  } else if (kind === 'gs') {
    while (gsBusy < 2) {
      const j = next()
      if (!j) return
      gsBusy++
      mkdirSync(dirname(j.out), { recursive: true })
      // (the page's width isn't known here: a letter page's, 8.5 in, gives about the width asked for)
      execFile('gs', ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=jpeg', '-dJPEGQ=80', `-dFirstPage=${j.page}`, `-dLastPage=${j.page}`,
        `-r${Math.max(10, Math.round(j.w / 8.5))}`, '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', `-sOutputFile=${j.out}.tmp`, j.path], { timeout: 60_000 }, e => {
        gsBusy--
        if (e) j.bad(e); else { renameSync(j.out + '.tmp', j.out); j.ok() }
        pump(kind)
      })
    }
  }
}
let gsBusy = 0
const next = () => { while (queue.length) { const j = queue.pop()!; if (!j.dead) return j } return null }

/** The thumbnail file of a page at (about) width `w`, drawn if need be. `cancelled` says whether the
 *  asker is gone. Rejects with 'no renderer' when nothing here can draw it. */
export async function thumb(home: string, path: string, page: number, w: number, cancelled: () => boolean): Promise<string> {
  const W = widthFor(w), out = thumbFile(home, path, page, W).replace(/\.jpg$/, '-n2.jpg')   // (n2: drawn to size)
  if (existsSync(out)) return out
  const kind = await findEngine(home)
  if (!kind) throw new Error('no renderer')
  let r = running.get(out)
  if (!r) {
    let job!: Job
    r = new Promise<void>((ok, bad) => { job = { path, page, w: W, out, ok, bad, dead: false } })
    queue.push(job)
    running.set(out, r)
    r.finally(() => running.delete(out)).catch(() => {})
    const check = setInterval(() => { if (cancelled() && !workers.some(x => x.job === job)) { job.dead = true; job.bad(new Error('gone')) } }, 100)
    r.finally(() => clearInterval(check)).catch(() => {})
    pump(kind)
  }
  await r
  return out
}
