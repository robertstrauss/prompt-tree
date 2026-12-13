// A bug report: GitHub's new-issue page, filled in with what the page can tell about itself (versions,
// the browser, the view, recent errors) and a note on what to add. Nothing is sent from here: the issue
// is written, read over and submitted by the user on GitHub. No titles, paths or content of theirs go in
// (paths in error text are cut to their last part; a home folder becomes ~).
import { useState } from 'react'
import { getAbout } from './api.ts'

const REPO = 'https://github.com/robertstrauss/prompt-tree'
const MAX_URL = 7600                                   // (GitHub refuses much longer addresses)

// the page's recent errors, from its start
const errors: { t: string; msg: string }[] = []
const scrub = (s: string) => s
  .replace(/(token|key|secret|password)=[^&\s"']+/gi, '$1=…')
  .replace(/(?:\/Users|\/home)\/[^/\s"')]+/g, '~')
  .replace(/(?:~|\/[\w.-]+)(?:\/[^/\s"')]+){2,}/g, m => '…/' + m.split('/').pop())
  .slice(0, 300)
const note = (msg: string) => { errors.push({ t: new Date().toISOString().slice(11, 19), msg: scrub(msg) }); if (errors.length > 12) errors.shift() }
if (typeof window !== 'undefined') {
  addEventListener('error', e => note(`${e.message}${e.filename ? ` (${e.filename.split('/').pop()}:${e.lineno})` : ''}`))
  addEventListener('unhandledrejection', e => note(`unhandled: ${(e.reason as Error)?.message ?? String(e.reason)}`))
  const ce = console.error.bind(console)
  console.error = (...a: unknown[]) => { note(a.map(x => (x instanceof Error ? x.message : typeof x === 'string' ? x : '')).join(' ').trim() || 'console.error'); ce(...a) }
}

export interface BugContext { [k: string]: string | number | boolean | undefined }

async function report(ctx: BugContext) {
  const w = window.open('about:blank', '_blank')       // (now, in the click: later it would be a blocked pop-up)
  let server: unknown
  try { server = await getAbout() } catch (e) { server = { error: scrub((e as Error).message) } }
  const page = {
    browser: navigator.userAgent,
    platform: (navigator as any).userAgentData?.platform ?? navigator.platform,
    viewport: `${innerWidth}×${innerHeight} @${devicePixelRatio}x`, screen: `${screen.width}×${screen.height}`,
    language: navigator.language, online: navigator.onLine, time: new Date().toISOString(),
    ...ctx,
  }
  const block = (o: unknown) => '```json\n' + JSON.stringify(o, null, 1) + '\n```'
  const body = (errs: typeof errors) => [
    '<!-- Thanks for reporting! Please describe the problem below. The diagnostics at the bottom were',
    '     filled in by the app: versions, your browser and what was on screen (no chat content or file',
    '     names). Look them over and remove anything you would rather not share before submitting. -->',
    '',
    '### What happened',
    '<!-- What did you do, what did you expect, and what happened instead? -->',
    '',
    '',
    '### Steps to reproduce',
    '1. ',
    '',
    '### Anything else',
    '<!-- A screenshot or screen recording helps a lot: paste or drag it here. Which agent (Claude Code,',
    '     Codex, Gemini…) and which view (Work/Explore, chat/document) were you in? -->',
    '',
    '',
    '<details><summary>Diagnostics</summary>',
    '',
    '**Server**', block(server), '**Page**', block(page),
    '**Recent errors**', errs.length ? block(errs) : '_none_',
    '</details>',
  ].join('\n')
  const url = (errs: typeof errors) => `${REPO}/issues/new?${new URLSearchParams({ title: 'Bug: ', labels: 'bug', body: body(errs) })}`
  let errs = errors.slice(), u = url(errs)
  while (u.length > MAX_URL && errs.length) { errs = errs.slice(1); u = url(errs) }   // the oldest errors give way
  if (w) { w.opener = null; w.location.href = u } else location.assign(u)
}

const BUG = <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
  <path d="M9 7.5V6a3 3 0 0 1 6 0v1.5" /><rect x="7" y="7.5" width="10" height="12" rx="5" /><path d="M12 11v8.5M7 12H4M17 12h3M7.5 16.5 5 19M16.5 16.5 19 19M7.5 9 5 6.5M16.5 9 19 6.5" />
</svg>

/** The bug icon over the canvas, bottom right (not in zen). */
export function BugButton({ ctx, hidden }: { ctx: BugContext; hidden?: boolean }) {
  const [busy, setBusy] = useState(false)
  if (hidden) return null
  return <button className="bugbtn" title="Report a bug: opens a GitHub issue filled in with diagnostics (you review it before sending)" disabled={busy}
    onClick={() => { setBusy(true); report(ctx).finally(() => setBusy(false)) }}>{BUG}</button>
}
