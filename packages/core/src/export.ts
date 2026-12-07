// Export a tree back to its source format, from the verbatim chunks kept at import.
import type { Store, Tree } from './store.ts'
import { FORMAT as CC } from './adapters/claudeCode.ts'
import { FORMAT as CG } from './adapters/chatgpt.ts'

export function exportTree(store: Store, tree: Tree): { format: string; data: Buffer } {
  const fmt = tree.chunks[0]?.format
  if (fmt === CC) return { format: CC, data: Buffer.concat(tree.chunks.map(c => store.getBlob(c.ref))) }
  if (fmt === CG) {
    const last = tree.chunks.at(-1)!          // a later export of the same conversation supersedes
    return { format: CG, data: store.getBlob(last.ref) }
  }
  throw new Error(`tree ${tree.info.id} has no source chunks to export (made in prompt-tree?)`)
}

/** Several ChatGPT trees → one conversations.json array. */
export function exportChatGPT(store: Store, trees: Tree[]): string {
  return '[' + trees.map(t => exportTree(store, t).data.toString('utf8')).join(',') + ']'
}
