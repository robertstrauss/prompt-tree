// A new chat (or note): a full-screen editor with nothing above it, just the prompt, in a folder (the
// root by default; one that doesn't exist yet is made on sending). It sends to the default of the
// settings (an agent, the editor or the shell), or what the field is switched to; once the first turn is
// written it opens. Left with nothing typed it vanishes; left with text it stays a draft, a card of its
// own on the canvas under its folder, and a click there brings it back here.
import { useState } from 'react'
import { Composer, EDITOR } from './Composer.tsx'
import { drafts } from './drafts.ts'
import { makeDir, newChat, runEvents } from './api.ts'
import { tilde } from './RootPicker.tsx'

/** A new chat's draft key: where it goes and what it is, so its card can be placed and reopened. */
export const newKey = (dir: string, doc: boolean, id = Date.now().toString(36)) => `new:${id}:${doc ? 1 : 0}@${dir}`
export const parseNewKey = (k: string) => {
  const m = /^new:([^:@]+):([01])@(.*)$/.exec(k)
  return m ? { id: m[1], doc: m[2] === '1', dir: m[3] } : null
}

export function NewChat({ draftKey, home, model, onClose, onStarted }: {
  draftKey: string; home: string; model?: string; onClose: () => void; onStarted: (turn: string) => void
}) {
  const k = parseNewKey(draftKey)!
  const doc = k.doc
  model ??= doc ? EDITOR : undefined
  const [folder, setFolder] = useState(tilde(k.dir, home))
  const [busy, setBusy] = useState<{ out?: string; error?: string } | null>(null)
  const abs = (f: string) => (f.trim().startsWith('~') ? home + f.trim().slice(1) : f.trim()) || k.dir
  // leaving: a draft moved to another folder goes with it
  const close = () => {
    const d = drafts.get(draftKey), to = abs(folder)
    if (d && to !== k.dir) { const nk = newKey(to, doc, k.id); drafts.save(nk, nk, d.text, d.model); drafts.remove(draftKey) }
    onClose()
  }
  const send = async (text: string, models: string[]) => {
    setBusy({})
    try {
      const { path } = await makeDir(abs(folder))
      const run = await newChat({ cwd: path, text, model: models[0], ...(doc ? { doc: true } : {}) })
      drafts.remove(draftKey)
      runEvents(run, e => {
        if (e.type === 'pt_text') setBusy({ out: e.text })
        else if (e.type === 'assistant') {
          const t = (e.message?.content ?? []).filter((x: any) => x.type === 'text').map((x: any) => x.text).join('\n')
          if (t) setBusy(b => ({ out: `${b?.out ? b.out + '\n\n' : ''}${t}` }))
        } else if (e.type === 'pt_done') {
          if (e.turn && !e.error) onStarted(e.turn)
          else setBusy({ error: e.error ?? 'nothing was written' })
        }
      })
    } catch (x) { setBusy({ error: (x as Error).message }) }
  }
  return (
    <div className="newchat" onPointerDown={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape' && !busy) close() }}>
      <div className="nc-col">
        <div className="nc-head">
          <span>{doc ? 'New note in' : 'New chat in'}</span>
          <input value={folder} spellCheck={false} onChange={e => setFolder(e.target.value)} title="The folder it works in (made if it doesn't exist)" />
          <button className="nc-x" title="Close (esc): kept as a draft if anything is written" onClick={close}>×</button>
        </div>
        <Composer key={model ?? ''} draftKey={draftKey} defaultModel={model} atEnd autoFocus busy={!!busy && !busy.error} onSend={send} />
        {busy && <div className={`nc-run${busy.error ? ' err' : ''}`}>{busy.error ?? (busy.out ? busy.out.slice(-600) : 'starting…')}</div>}
      </div>
    </div>
  )
}
