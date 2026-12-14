// The copy button on a card (a prompt, a reply, a page, a script's part): its text as markdown; a PDF
// page as MinerU reads it (text with its equations as LaTeX), else the page's own text.
import { useState } from 'react'

const ICON = <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden><rect x="5" y="5" width="8.5" height="9" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M10.5 5V3.6c0-.9-.7-1.6-1.6-1.6H4.1c-.9 0-1.6.7-1.6 1.6v6.3c0 .9.7 1.6 1.6 1.6H5" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>

/** Copies what `get` gives. A slow one (a page read by MinerU) is handed to the clipboard as it comes, so
 *  the click still counts for browsers that want the copy to come from it. */
export function CardCopy({ get, title = 'Copy' }: { get: () => string | Promise<string>; title?: string }) {
  const [st, setSt] = useState<'' | 'busy' | 'done' | 'err'>(''), [why, setWhy] = useState('')
  const go = async (e: React.MouseEvent) => {
    e.stopPropagation()
    const v = get()
    try {
      if (typeof v === 'string') await navigator.clipboard.writeText(v)
      else {
        setSt('busy')
        if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': v.then(t => new Blob([t], { type: 'text/plain' })) })])
        } else await navigator.clipboard.writeText(await v)
      }
      setSt('done'); setWhy('')
    } catch (err) { setSt('err'); setWhy((err as Error).message) }
    setTimeout(() => setSt(''), 1800)
  }
  return <button className={`cardcopy${st ? ` ${st}` : ''}`} title={st === 'err' ? `Not copied: ${why}` : title} onClick={go}
    onMouseDown={e => e.stopPropagation()}>{st === 'busy' ? '…' : st === 'done' ? '✓' : st === 'err' ? '⚠' : ICON}</button>
}

/** A PDF page's text with LaTeX: MinerU's reading (local), else `fallback` (the page's text layer). */
export const pageMarkdown = (path: string, page: number, fallback: string): Promise<string> =>
  fetch('/api/pagemd', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, page }) })
    .then(r => r.json()).then(j => (j.md ? String(j.md) : fallback), () => fallback)
