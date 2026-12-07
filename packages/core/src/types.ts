// Data model (SPEC §1.1). Provider-neutral, append-only.

export type NodeId = string   // ULID (time part = the event's own timestamp)
export type TreeId = string
export type BlobRef = string  // sha256 hex of a blob under blobs/

export type Kind = 'message' | 'tool_call' | 'tool_result' | 'heading' | 'commit' | 'note' | 'sticky'
export type Role = 'user' | 'assistant' | 'system' | 'tool'

export interface Actor { provider: string; model?: string; agent?: string }

export interface RunSpec { runtime: 'python' | 'pyodide' | 'js' | 'shell' | 'wolfram' | 'lean'; env?: string; cwd?: string }

export type Block =
  | { t: 'text'; md: string }
  | { t: 'image'; blob: BlobRef; mime?: string; alt?: string }
  | { t: 'code'; lang: string; src: string; run?: RunSpec; outputs?: Block[] }
  | { t: 'thinking'; text?: string; redacted?: boolean; provider: string }
  | { t: 'tool_use'; name: string; input: unknown; id: string }
  | { t: 'tool_result'; for: string; content: Block[]; is_error?: boolean }
  | { t: 'file'; blob: BlobRef; name: string; mime: string }
  /** A page of a PDF on disk (a document's node; its text is a text block beside it). */
  | { t: 'page'; path: string; page: number; of: number; ar?: number }   // ar: height / width

/** Where the exact provider-native payload lives: a blob, and optionally a line or key inside it. */
export interface RawRef { format: string; ref: BlobRef; line?: number; key?: string }

export interface Node {
  id: NodeId
  parents: NodeId[]
  ts: string
  kind: Kind
  role?: Role
  actor?: Actor
  content: Block[]
  raw?: RawRef
  source?: { adapter: string; uri: string; anchor?: string }
  derived?: { title?: string; summary?: string; previews?: BlobRef[]; embedding?: BlobRef }
  meta?: Record<string, unknown>
}

/** What a context transform did (SPEC §1.3, §2.3). Recorded on nodes made from a replayed path. */
export interface ContextTransform {
  type: 'compact' | 'replay' | 'seeded' | 'native'
  target?: string
  changes?: string[]
}

// ---- event log (one JSON object per line in trees/<tree>.jsonl) ----------------------------

export interface TreeInfo { id: TreeId; title?: string; adapter?: string; uri?: string; created: string }

export type Event =
  | { e: 'tree'; tree: TreeInfo }
  | { e: 'node'; node: Node }
  /** Later values override earlier ones; null deletes the key. `id` is a node or the tree id. */
  | { e: 'meta'; id: string; ts: string; set: Record<string, unknown> }
  /** A chunk of the source file, kept verbatim for lossless export (in order). */
  | { e: 'chunk'; format: string; ref: BlobRef; lines?: number; ts: string }
