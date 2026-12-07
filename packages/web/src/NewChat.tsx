// A new chat: a prompt field under the workspace name, in a folder (the root by default; one that
// doesn't exist yet is made on sending). It sends to the default of the settings (an agent, the
// editor or the shell), or what the field is switched to; once the first turn is written it opens.
import { useState } from 'react'
import { Composer } from './Composer.tsx'
import { drafts } from './drafts.ts'
import { makeDir, newChat, runEvents } from './api.ts'
import { tilde } from './RootPicker.tsx'
import { EDITOR } from './Composer.tsx'

/** `doc`: a new document (documents view): a note in the markdown editor by default. */
export function NewChat({ dir, home, model, doc, onClose, onStarted }: {
  dir: string; home: string; model?: string; doc?: boolean; onClose: () => void; onStarted: (turn: string) => void
}) {
  const KEY = doc ? 'new-doc' : 'new-chat'
  model ??= doc ? EDITOR : undefined
  const [folder, setFolder] = useState(tilde(dir, home))
  const [busy, setBusy] = useState<{ out?: string; error?: string } | null>(null)
  const send = async (text: string, models: string[]) => {
    setBusy({})
    try {
      const { path } = await makeDir(folder.trim() || dir)
      const run = await newChat({ cwd: path, text, model: models[0], ...(doc ? { doc: true } : {}) })
      drafts.remove(KEY)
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
    <div className="newchat" onPointerDown={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape' && !busy) onClose() }}>
      <div className="nc-head">
        <span>{doc ? 'New note in' : 'New chat in'}</span>
        <input value={folder} spellCheck={false} onChange={e => setFolder(e.target.value)} title="The folder it works in (made if it doesn't exist)" />
        <button className="nc-x" title="Close (esc)" onClick={onClose}>×</button>
      </div>
      <Composer key={model ?? ''} draftKey={KEY} defaultModel={model} atEnd single autoFocus busy={!!busy && !busy.error} onSend={send} />
      {busy && <div className={`nc-run${busy.error ? ' err' : ''}`}>{busy.error ?? (busy.out ? busy.out.slice(-600) : 'starting…')}</div>}
    </div>
  )
}
