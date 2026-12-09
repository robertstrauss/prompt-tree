// The keyboard shortcuts, to see and change: click one, press the new keys (Esc keeps it; Backspace
// clears it). A combo another action has is flagged.
import { useEffect, useState } from 'react'
import { ACTIONS, comboOf, keyOf, pretty, setKey, useKeys } from './keys.ts'

const WHERE = { canvas: 'On the canvas', chat: 'In a chat or document', anywhere: 'Anywhere' } as const

export function KeysDialog({ onClose }: { onClose: () => void }) {
  useKeys()
  const [rec, setRec] = useState<string | null>(null)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!rec) { if (e.key === 'Escape') { e.preventDefault(); onClose() } return }
      e.preventDefault(); e.stopPropagation()
      if (e.key === 'Escape') return setRec(null)
      if (e.key === 'Backspace' || e.key === 'Delete') { setKey(rec, ''); return setRec(null) }
      const c = comboOf(e)
      if (!c) return
      setKey(rec, c); setRec(null)
    }
    addEventListener('keydown', k, true)
    return () => removeEventListener('keydown', k, true)
  }, [rec, onClose])
  const clash = (id: string) => { const c = keyOf(id); return !!c && ACTIONS.some(a => a.id !== id && keyOf(a.id) === c) }
  return (
    <div className="keys-back" onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="keys-dlg" role="dialog" aria-label="Keyboard shortcuts">
        <div className="keys-head"><b>Keyboard shortcuts</b><button className="nc-x" title="Close (esc)" onClick={onClose}>×</button></div>
        {(['canvas', 'chat', 'anywhere'] as const).map(w => (
          <div key={w}>
            <div className="settings-sec">{WHERE[w]}</div>
            {ACTIONS.filter(a => a.where === w).map(a => (
              <div key={a.id} className="keys-row">
                <span>{a.label}</span>
                <button className={`kbd${rec === a.id ? ' rec' : ''}${clash(a.id) ? ' clash' : ''}`} title={clash(a.id) ? 'Another action has these keys' : 'Click, then press the new keys'}
                  onClick={() => setRec(rec === a.id ? null : a.id)}>{rec === a.id ? 'press keys…' : pretty(keyOf(a.id))}</button>
                <button className="keys-reset" title={`Back to ${pretty(a.def)}`} disabled={keyOf(a.id) === a.def} onClick={() => setKey(a.id, null)}>↺</button>
              </div>
            ))}
          </div>
        ))}
        <div className="keys-foot">Esc stops recording; Backspace removes a shortcut.</div>
      </div>
    </div>
  )
}
