# prompt-tree

Local-first explorer for branching AI conversations. See [SPEC.md](SPEC.md). Milestones 1–2:
the store, importers for Claude Code sessions and ChatGPT exports, the `pt` CLI, and the canvas.

Needs Node 24 or later (no native dependencies).

```bash
pnpm install          # dev only: TypeScript and Node types
pnpm pt import claude-code                       # all of ~/.claude/projects; re-run to pick up new turns
pnpm pt import chatgpt ~/Downloads/conversations.json
pnpm pt ls
pnpm pt show <tree>                              # branches; linear runs folded to user prompts (--full for all)
pnpm pt context <node> -f transcript|json|anthropic|openai
pnpm pt export <tree> -o copy.jsonl              # byte-identical to the source
pnpm pt search tool calls
pnpm test && pnpm typecheck

pnpm build && pnpm pt serve                      # the canvas at http://127.0.0.1:4777
pnpm dev                                         # or: Vite dev server on :4778 (with pt serve running)
```

Canvas: scroll to pan (locked to the main axis per gesture), pinch or ⌘-scroll to zoom around the
cursor, drag the background, `f` fits everything, `1` is 100 %. Hover a card for its answer and
images; click opens the chat at that turn, ◧ opens it beside the canvas; Esc closes.

Ids accept any unique prefix (node ids also their last 8 characters, as `pt` prints them).
The store lives in `$PT_HOME` or `~/.prompt-tree`:

```
trees/<tree>.jsonl     append-only events: tree, node, meta (overrides), chunk (verbatim source)
blobs/ab/<sha256>      source chunks, images, files
index.sqlite           rebuildable cache: trees, nodes, FTS5 (pt reindex)
```

Layout: `packages/core/src` (types, store, ulid, context and replay, export, index, adapters,
turns and layout for the canvas), `packages/cli/src` (`pt`, `pt serve`), `packages/web/src` (React
canvas and chat), tests in `packages/core/test`.
