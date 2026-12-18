# prompt-tree — spec

A local-first explorer for branching AI conversations (and other timestamped trees). Every chat with
every model lives in one **append-only, timestamped DAG**. It is shown as neat, git-graph-style columns
on a zoomable canvas. You can search it, prune it to what's relevant, and zoom straight into any
node to keep chatting from it.

Status: draft spec, 2026-12-05; milestones 1–2 built 2026-12-06 (see §11–12), milestone 3 on 2026-12-07 (notes in §1.3, §2.2, §2.3), milestone 4 on 2026-12-07 (note in §4.3); ideas for later in §14. Items marked **(verify)** are assumptions to check before building.

---

## 0. Principles

1. **Preserve histories.** Nothing is overwritten. Editing a message, switching model or compacting
   context always creates a new branch; the original path stays reachable. Every node records exactly
   what context was sent to which model (reproducibility).
2. **Context = ancestry.** A node's context is the path from its root to itself. Branches split off
   *below* the node whose context they share.
3. **The canvas is the file browser.** Chats are not a list. Independent chats are columns, branches
   are lanes, and search reshapes the tree instead of returning a list of hits.
4. **Any prompt field, any model.** Model choice is per prompt, not per chat.
5. **Dense, not chatty.** Node summaries are telegraphic ("ELK vs dagre; pick ELK: edge routing,
   subflows"), never "In this conversation, the user asked…".
6. **Gestures feel native.** Zoom, enter and exit follow the fingers continuously, like macOS Mission
   Control, never a fixed-speed animation fired at a threshold.

---

## 1. Data model and storage (general, not chat-specific)

### 1.1 Node

```ts
type NodeId = string            // ULID: sortable by creation time, unique offline
interface Node {
  id: NodeId
  parents: NodeId[]             // usually 1; 0 for a root; >1 only for explicit merges
  ts: string                    // ISO-8601, when the event happened (not import time)
  kind: 'message' | 'tool_call' | 'tool_result' | 'heading' | 'commit' | 'note' | 'sticky'
  role?: 'user' | 'assistant' | 'system' | 'tool'
  actor?: { provider: string; model?: string; agent?: string }   // e.g. anthropic/claude-…, acp:codex
  content: Block[]              // canonical, provider-neutral
  raw?: { format: string; ref: BlobRef }   // exact provider-native payload, for lossless replay/sync
  source?: { adapter: string; uri: string; anchor?: string }       // file#heading, repo@sha, session file+line
  derived?: { title?: string; summary?: string; previews?: BlobRef[]; embedding?: BlobRef }  // cached, regenerable
  meta?: Record<string, unknown> // flags: dismissed sticky, pinned, context_transform, …
}

type Block =
  | { t: 'text'; md: string }                       // markdown + LaTeX ($…$, $$…$$)
  | { t: 'image'; blob: BlobRef; alt?: string }
  | { t: 'code'; lang: string; src: string; run?: RunSpec; outputs?: Block[] }  // agent-executed code
  | { t: 'thinking'; text?: string; redacted?: boolean; provider: string }    // provider-specific; may not replay
  | { t: 'tool_use'; name: string; input: unknown; id: string }
  | { t: 'tool_result'; for: string; content: Block[]; is_error?: boolean }
  | { t: 'file'; blob: BlobRef; name: string; mime: string }

interface RunSpec { runtime: 'python' | 'pyodide' | 'js' | 'shell' | 'wolfram' | 'lean'; env?: string; cwd?: string }
```

- **Edges carry the semantics.** A branch is just a node with a parent that already has children.
  A sticky note is a branch whose root has `kind: 'sticky'` and `meta.anchor = { node, quote, offset }`.
- **Blobs** (images, files, raw payloads) are content-addressed (`sha256`) under `blobs/`, deduplicated.

### 1.2 On disk

```
~/.prompt-tree/                  (or per-project .prompt-tree/)
  trees/<tree-id>.jsonl          append-only event log: node-created, meta-changed, … (one JSON per line)
  blobs/<sha256[:2]>/<sha256>    content-addressed binaries and raw payloads
  index.sqlite                   derived, rebuildable: nodes, edges, FTS5 text, vector index, layout cache
  sources.toml                   registered adapters (markdown folders, git repos, agent session dirs)
```

- JSONL logs are the source of truth: easy to diff, sync and git. SQLite is only a cache, rebuilt from
  the logs at any time. Full-text search uses FTS5; embeddings use a vector extension such as
  sqlite-vec **(verify)**.
- Appends are cheap, and nodes are never rewritten in place. A metadata change (dismiss a sticky, retitle)
  is a new event that overrides the earlier value.

### 1.3 Feeding context to an agent

`context(n)` = the blocks of every node on the path root → `n`, then transformed for the target:

1. **Native resume** when the target is the agent that produced the path, using its own session
   (e.g. a Claude Code session id; `--resume`, and `--fork-session` to branch **(verify flags)**).
2. **Message replay** for API and local models: canonical blocks are converted to that provider's message
   format. Blocks the target can't take (another provider's signed thinking, unknown tool schemas)
   become text or are dropped. Every change is recorded in `meta.context_transform` on the new node.
3. **Seeded prompt** for agents that can't take a message list (CLI agents without a resume for foreign
   history): the path is rendered as a compact transcript in the first prompt. The node is flagged
   `replayed: 'seeded'`.
   - *Built (Claude Code):* sending with Claude from a turn Claude Code did not write (a local model's or
     API reply, an edit) starts `claude -p --session-id <new>` in the session's folder, the first prompt
     being `<prior-conversation>` + `transcript(path)` + `</prior-conversation>` + the prompt. Instead of a
     node flag, the new session's tree gets `meta.seeded_from: {tree, node}`, and the forest links its
     first turn to that turn (`spawn: 'seed'`, "↳ Claude Code" on the card). The chat shows the
     transcript folded; titles leave it out.

Cache `context(n)` keyed by node id. Because the store is append-only, a node's ancestry never changes.

### 1.4 Adapters (import, live sync, export)

| Source | Shape | Notes |
|---|---|---|
| Claude Code sessions | `~/.claude/projects/*/*.jsonl` (+ `<session>/subagents/*.jsonl`) with uuid / parentUuid links | Nearly a DAG, but not context = ancestry as written: see §11. Live-tail works (only complete lines; re-import appends) |
| Codex CLI sessions | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (`$CODEX_HOME`) | *Built:* `pt import codex`. Response items chain in order; developer messages and injected context are `system`; reasoning kept when it has a summary; function and custom tool calls with their outputs; compactions as notes. Re-import adds only new lines |
| ChatGPT export | `conversations.json`, each conversation a `mapping` of nodes with parent/children and `create_time` | Already a tree, including edit branches |
| Claude.ai export | data export JSON | Linear per conversation; branch info may be missing **(verify)** |
| API / local-model chats made in prompt-tree | native | Exact raw payloads kept |
| Markdown notebooks | headings with timestamps: `## 2026-12-05 14:30 Title`, or `<!-- ts: … -->` after the heading | Each heading becomes a node in a column; entering it opens the editor at that heading |
| Git repos | `git log --all --date-order` with parents | The sidebar (§9) |
| Jupyter / marimo | cell execution times, or headings | Later |

**Finding timestamps on import:** explicit fields first; then file mtime and git blame for markdown;
then neighbouring nodes. Inferred timestamps are marked `meta.ts_inferred = true` and drawn dimmer.
*Built:* inferred cards are dimmer, and their time reads "≈".

---

## 2. Models and agents

### 2.1 Model selector in every prompt field

- Every prompt field, including mid-conversation, inline edits and sticky notes, has a model dropdown.
  It defaults to the model of the node being replied to.
- Choosing a different model mid-chat and sending replays `context(n)` to the new model (§1.3), and the new
  reply becomes a child of `n`. The canvas shows a model badge where the model changes along a path.
- A "send to several" option starts one sibling branch per selected model from the same prompt,
  for comparing answers.
  **Built (2026-12-07):** "+" beside the model picker adds models; the prompt goes to each as its own
  run and branch (siblings under the turn), the replies stream side by side, and the first to succeed
  opens when all are done. Not in sticky notes.

### 2.2 Connections screen (ACP first)

One settings screen lists every connected agent or model with its status, and guides you through
connecting the rest:

| Kind | How | Auth |
|---|---|---|
| ACP agents: Claude Code, Codex, Gemini CLI, OpenCode, … | Agent Client Protocol over stdio; discovered from PATH and the ACP registry | The agent's own login |
| Local models: Ollama, LM Studio, mlx-vlm / mlx-openai-server, llama.cpp | OpenAI-compatible endpoint, auto-detected on default ports | None |
| APIs: Anthropic, OpenAI, Google, OpenRouter | API key in the macOS Keychain | Key |

- The screen detects what is installed, shows one-click setup commands, and tests each connection with a
  round trip.
- **Licensing rule (Claude):** use Claude subscriptions only through the **unmodified `claude` binary**,
  signed in through Anthropic's own flow. prompt-tree never reads, stores or forwards Claude OAuth
  tokens. ACP adapters built on the Agent SDK are a grey area for subscription logins **(verify)**, so
  the subscription path is the plain binary (`claude -p --output-format stream-json`, `--resume`).
  ChatGPT logins are fine through Codex or "Sign in with ChatGPT" **(verify current terms)**.
- *Built (M3):* the Anthropic API (`anthropic/<model>`, the official SDK, streamed, adaptive thinking
  shown summarised, server-side refusal fallback on, tool calls from Claude Code replayed with their
  tools declared and `tool_choice: none`), and OpenAI and OpenRouter (`openai/…`, `openrouter/…`,
  keyed `chat/completions`). Keys: an environment variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
  `OPENROUTER_API_KEY`), an `ant auth login` profile for Anthropic, or prompt-tree's own keychain item,
  `security add-generic-password -s prompt-tree -a <anthropic|openai|openrouter> -w`. Only those items
  are read.
- *Built (2026-12-07):* the connections screen, a section of the settings pane: agents (Claude Code;
  Codex and Gemini CLI detected, not yet driven), local model servers, APIs and the embedding model, each
  with a status dot, a free round-trip test (`--version`, or a model list) and setup commands that copy on
  click. Not yet ACP: agents other than Claude Code are not sent to.

### 2.3 Editing turns

- For backends whose context the client controls (local models, APIs, replayed paths), **any message,
  user or assistant, is editable**. Saving creates a sibling node with the edited content plus a new
  branch from it. The original stays put.
- For agents that keep their own history (CLI agents), editing an earlier turn forks: native fork-resume
  where the agent supports it, otherwise a seeded replay of the edited path. The UI shows which happened.
- *Built:* ✎ on a prompt puts its text in the "branch here" composer where it was sent (above it), so
  sending makes the new branch with any model; ✎ on a reply opens it in the editor pane (§2.4) as
  Markdown, saved as a sibling. Claude Code continues from an edited reply through a seeded prompt (§1.3).
- **Compaction is a branch too.** "Compact from here" makes a node whose content replaces its ancestors'
  context with a summary. Its context is just that node, but it still links to the full path. A
  turn-picker lets you tick which turns are kept verbatim, summarised or dropped. The choice is saved in
  `meta.context_transform`.

### 2.4 Rendered content is inspectable, copyable and editable

Every rendered element in a message keeps a pointer to the source it came from: the character range in
the markdown, or the `code` block that generated it. Elements include equations (inline and display),
tables, diagrams (Mermaid, TikZ), images, plots, widgets and formatted markdown sections.

- **Hover toolbar** at the element's top-right corner (inline math: on hover or click), with three buttons:
  - **`</>` toggle:** swap the rendered view for its source in place (LaTeX, markdown table, Mermaid,
    or the Python/JS that produced a plot, with runtime and outputs).
  - **copy:** copies the source. A small menu offers other formats where they make sense: a table as
    markdown, CSV or TSV; an equation as LaTeX or MathML; a plot's code or its image.
  - **open in editor ↗:** opens the source in an editor pane.
- **Editor pane:** shows the source with a live preview. Code blocks keep their `RunSpec` (runtime,
  environment, working directory), so the agent's code reruns under the same rules. Saving creates a
  child node holding the edited version; the original message is never changed (§0.1). An "external
  editor" option writes a temporary file and watches it for changes.
- **Hidden code is still stored.** When an agent shows only a result (a plot from a tool run, an
  artifact), the producing code is captured from the tool call in the transcript. If it isn't
  available, the toolbar says so instead of hiding the button.
- Keyboard: with the cursor on an element, ⌘⌥U toggles source and ⌘⇧C copies it.
- *Built:* the toolbar on equations, tables, code, widgets and images (copy as LaTeX/MathML, Markdown/CSV/TSV,
  PNG); the editor pane with a live preview, Run for python/js/shell under the session's `cwd`, and an
  external editor through a watched temporary file. The edit is saved as a **sibling** of the message
  (same parent, `meta.edit_of`), not a child: as a child of a message with no replies yet it would just
  continue the same turn, and a replay from it would send both the original and the edit.

### 2.5 Rich and interactive output, the same for every model

The interactive visuals in the ChatGPT, Gemini and Claude apps are drawn by those apps. Each model
produces a tool call or markup, and the app renders it. Through an API or a CLI you only get the raw
call, so **prompt-tree supplies its own render tools and draws them itself**, the same way for every
backend:

- **The `pt-render` MCP server** (stdio, local) offers these tools. Each input is the source, so §2.4
  (inspect, copy, edit) applies automatically:
  - `show_chart(vega_lite_spec)`
  - `show_widget(html | svg)` (sandboxed iframe, no network by default)
  - `show_table(rows, columns)`
  - `show_math(latex)`
  - `show_diagram(mermaid)`
  - `run_and_show(code, RunSpec)` (runs locally, renders the output, keeps the code)
- **It also serves [MCP Apps](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/)
  (`ui://` resources),** so third-party MCP servers' interactive UIs render too.
- **Hooking it up per backend:**
  - **Claude Code:** `claude -p --output-format stream-json --verbose --mcp-config pt-render.json`, plus
    an appended system prompt saying when to use the render tools **(verify flags)**. Each `tool_use`
    block arrives in the stream with its input, and prompt-tree renders it inline at that point in the
    message.
  - **Codex and Gemini CLI:** register the same MCP server in their config, and parse tool calls from
    their event streams or ACP.
  - **APIs and local models:** pass the tools as ordinary function definitions. prompt-tree executes the
    calls itself.
- *Built (2026-12-07):* `pt render-mcp` (stdio, `packages/cli/src/render-mcp.ts`) with the six tools.
  With the Advanced setting "Render tools for Claude Code" on, runs get `--mcp-config` (the server),
  `--allowedTools` (the show_* tools only; `run_and_show` stays under the user's own claude permissions)
  and `--append-system-prompt` (when to use them). Calls under any MCP prefix draw inline through the
  fenced-block renderers; `run_and_show` shows its code and output. Not built: MCP Apps (`ui://`), Codex and
  Gemini hookup, offering the tools to API and local-model runs.
- **Plain fenced blocks still render with no tool call:** ` ```mermaid `, ` ```vega-lite `,
  ` ```html-widget `, `$$…$$`. This covers models with weak tool use. *Built:* mermaid (strict security),
  Vega and Vega-Lite (vega-embed, SVG), and html-widget in a sandboxed frame whose CSP blocks the network,
  sized to its content; each inside the `</>` toolbar.
- **Hosted interpreters:** ChatGPT's and Gemini's built-in code execution return files or images, not
  live widgets. Keep their code and outputs, and offer "re-run locally as interactive" through
  `run_and_show`.

#### Native-compatible tool profiles (backward compatibility)

Rendering is driven by a **renderer registry keyed by (provider, tool name)**, not by prompt-tree's own
tools. So chats made elsewhere render the same way:

| Profile | Native tools to recognise and offer (same names and input schema) | Rendered as |
|---|---|---|
| Claude desktop / Claude Code app | `mcp__visualize__show_widget {title, widget_code (SVG or HTML), loading_messages}`; artifact publish tools | Inline sandboxed widget; artifact card with source |
| claude.ai | Artifacts (`type`: html, react, svg, mermaid, markdown, code) and the analysis tool **(verify export shape)** | Artifact panel or inline; React compiled in the sandbox |
| ChatGPT | Canvas `canmore.create_textdoc` / `update_textdoc {name, type, content}`; `python` code with its outputs **(verify export shape)** | Canvas doc in the editor pane; outputs with `</>` |
| Gemini | Canvas / code execution as found in Takeout **(verify; likely HTML-only)** | Best-effort |
| prompt-tree | `pt-render` tools (above) | — |

- **Import:** adapters map each native call to a `code` / `tool_use` block, tagged with its profile.
  If no renderer is registered, the call shows as raw JSON with copy and open buttons (§2.4), never hidden.
- **Continuing an imported chat** keeps its profile. The MCP server offers the *same tool names and
  schemas* that appear in the history, so the model sees consistent tools and its earlier calls stay valid
  context. New chats default to the profile of the chosen model's home app, so output looks as it does in
  that app. `pt-render` is used only when the user picks it.
- **Switching model mid-chat:** earlier calls stay as they are in history. The new model is offered its own
  profile's tools, and the old calls are replayed as text descriptions if its API rejects foreign tool
  schemas (recorded in `context_transform`, §1.3).
- **No copied system prompts.** Only tool names and input schemas are matched. The guidance on when to
  draw a visual is prompt-tree's own short instruction.

---

## 3. Chat view

### 3.1 Sticky notes (highlight → quick side question)

1. Select text in any message. A small floating **ask** button appears; ⌘⇧K does the same.
2. A comment bubble opens to the **right of the chat column, level with the selection**, like a Google
   Docs or Word comment, with a prompt field and model dropdown. Several stickies on one message stack
   without overlapping, with leader lines to their anchors.
3. Sending creates a **full branch** in the tree: a `sticky` root anchored to the quote, whose context is
   the main chat up to that message plus the quote. The **first question and answer** show inside the
   bubble; longer replies scroll inside it.
4. **×** dismisses the bubble from the chat view for good (`meta.dismissed = true`), but the branch stays
   in the tree as a normal branch, drawn with a sticky glyph.
5. **⤢** expands that branch to a full-page chat (the same as entering its node, §5).

### 3.2 General

- One message column with markdown, live LaTeX and code highlighting.
- Branch points inside a chat show as small fork markers in the margin. Hover shows the other
  branches' titles; click switches path.

### 3.3 A fork shows only itself; a wire leads back to its context (rule, 2026-12-08)

- **A fork's chat view starts at the turn where it leaves the main line.** The context above it (the
  turns, or a document's pages, it was branched from) is *not* shown in it, and its minimap starts
  there too. Its top is a **wire back**: a dashed link with the parent conversation's title and the turn
  it branched from, which opens that context (◫ beside). This also holds for a session seeded with
  context from elsewhere (an ask on a document, Claude Code continuing another model's turn).
- **The main line keeps its full context**, scrollable from the first turn. The main line is, at each
  turn, the continuation with the most below it (the path's own way down; in a document, the next page);
  every other child is a fork, as are sticky notes and asks.
- **Why:** with the context repeated above a fork, it is unclear which one you are in when reading the
  upper part, and it is easy to get lost; and for a document, pages of context before a short
  conversation make no sense when the whole document is open elsewhere.
- **What a seed carried is one line, not its text:** a bubble "**Document:** Title (N pages).
  **Selection:** “…”" (or "**Context:** the conversation above, as a transcript"), then the user's own
  words. Cards and sticky notes show the question alone, never the prepended context.

---

## 4. Tree canvas

### 4.1 Layout (git-graph style, not free-form)

- Each independent chat (root) is a **column**. Nodes in a column run straight down in order.
- A branch leaves its parent node and runs in its own **lane** directly to the right (lanes assigned
  like `git log --graph`), then straight down. Nodes can't be dragged. Layout is deterministic, so a tree
  always looks the same.
- Lane assignment keeps sibling branches next to each other and reuses freed lanes, so the tree packs
  densely.
- Columns sit side by side and ordered by most recent activity, with an option to pin a column.
  *Built:* a pin above each column keeps it first, in pin order (saved locally).

### 4.2 Node rendering

- **At rest:** a dense one- or two-line summary title (generated by a local model, cached in
  `derived`), a model badge, a timestamp, and up to two thumbnail previews of important images or visual
  outputs. A node stands for a *run of turns*: consecutive turns with no branch point collapse into one
  node, which expands on zoom.
- **Hover:** grows slightly and shows the first few lines of body text plus larger previews.
  A **◧** button appears top-right.
- **Click:** full-screen chat at that point (§5).
- **◧:** half-screen. The chat opens as a column on the left half, and the canvas stays live on the right.
  Zooming or clicking another node there replaces the right half with that chat (two-chat compare).

- **Built (2026-12-07): dark mode** (a setting). Every colour in the stylesheets is mapped once into an
  `html.dark` copy of its rule. Greys flip lightness, pale tints become dark tints, and saturated inks
  keep their hue but get lighter. Shadows are kept, and the shell stays black. PDF pages are inverted
  with their hues kept; images and widgets are left as they are.

### 4.3 Search and pruning

The search bar sits top-left. Matching is **semantic plus exact**: BM25 (FTS5) and kNN over node
embeddings from a small local embedding model, merged; a local LLM can optionally re-rank the top hits.
A node's match test covers its own blocks, including tool outputs and code.

For each node $n$: $\text{hit}(n)$ is true if $n$ matches, and $\text{live}(n)$ is true if $n$ or
any descendant matches.

| State | Condition | Drawn as |
|---|---|---|
| **Match** | $\text{hit}(n)$ | Normal node, match highlighted |
| **Path** | $\text{live}(n) \wedge \neg\text{hit}(n)$ | Compact, grey, title only (keeps the route to matches) |
| **Dead head** | $\neg\text{live}(n)$, parent live (or root) | Grey, title only, no graphics, starting a dead branch |
| **Dead tail** | $\neg\text{live}(n)$, parent dead | Grey square **nodule** on a thin grey line (a "dead twig"); hover shows its title |

- **Density is kept constant.** Dead branches shrink to thin lines and lanes are re-packed, so matching
  branches move next to each other. Layout changes animate (positions tween, about 200 ms, interruptible).
- Search runs as you type, debounced. Clearing it animates back to the full tree.
- **Built (2026-12-07):** exact (FTS5, BM25) plus semantic: each turn's prompt and final answer is
  embedded by a local embedding model on an OpenAI-compatible endpoint (the first model named like
  `nomic-embed-text`, `bge`, `e5`…, or `PT_EMBED_MODEL`), cached in `index.sqlite` by the text's hash,
  and compared by cosine; the two lists merge by reciprocal rank. Cloud endpoints are never used for
  embeddings. The search box marks semantic matching with ≈ (its tooltip says which model, how far the
  embedding has got, or why there is none). Dead heads and tails are both drawn as thin lines (no
  nodules); the LLM re-rank is not built.
- **Automated events** (task notifications, slash commands without a request, their output, interruption
  markers) are hidden, their children moved up to the nearest shown turn; the setting "Show automated
  events" draws them as thin lines like non-matches, previewed on hover, in the tree and the minimap.

### 4.4 Zoom and gestures

- Pinch on the trackpad, or ⌘/Ctrl+scroll, zooms smoothly around the cursor. Two-finger scroll pans.
  **Axis snap:** a scroll within about 17° of horizontal or vertical moves along that axis only; other
  directions pan diagonally (a setting).
- **Semantic zoom:** detail grows with scale (title → body lines → full messages).

### 4.5 Timeline mode

The **timeline** checkbox, top-left under search, changes the layout:

- **Vertical position = time order** across all visible columns. Earlier is higher, as within a chat.
- **Horizontal grey grid lines** mark timestamps, with a monospace date/time label *in* the line (the line
  is broken around the text).
- **Compressed time over the visible columns only.** The rows are the sorted, de-duplicated timestamps of
  nodes in columns currently in view (plus a margin). Each row is one fixed row height, so gaps don't scale
  with elapsed time. When a column with nodes at in-between times scrolls into view horizontally, rows
  open to fit them. The row under the cursor stays still during that relayout.
- **Time scrubber:** a text box under the checkbox (shown only in timeline mode) displays the date/time
  under the mouse. Scrolling while over the box scrubs fast through time. The canvas snaps row by row, with
  a **haptic tick** at each timestamp passed (needs the native shell, §8).
  *Built:* the box shows the row's time under the mouse; the wheel over it steps row by row. No haptics
  (browser).

---

## 5. Entering a node (zoom-to-chat)

Zooming far enough into a node turns it into the full chat. This is one continuous gesture:

- **Progress** $p = \text{clamp}\big((s - s_0)/(s_1 - s_0),\,0,\,1\big)$, where $s$ is the on-screen
  width of the node under the cursor divided by its rest width. $s_0$ is where morphing starts and $s_1$
  is about the node filling the viewport width minus side margins.
- **The morph follows $p$ directly** while fingers are down: the node's box interpolates towards the chat
  column, the summary cross-fades into messages scrolled to that node, and the canvas dims (opacity
  $\approx 1 - 0.6p$).
- **On release:** if $p \ge 0.5$, spring to fully entered; otherwise spring back to the node. The spring
  starts at the gesture's release speed. One gesture can run straight from canvas zoom into the chat,
  with no second gesture.
- **Entered state:** the chat is an infinite vertical column (scrolling off the top and bottom of the
  screen) over the dimmed canvas, with gaps left and right where the canvas shows through. Only the
  **wires of branches leaving this chat** are drawn there. Each wire starts at its branch-point message
  and moves as the chat scrolls. Hovering a wire shows that branch's first-node title; clicking it
  switches to that branch.
- **Exit:** a pinch-out gesture reverses the morph, also tied to the fingers. The chat collapses to the
  node **currently scrolled to**, which may differ from where you entered. If a search is active and
  that node is a dead nodule, it collapses into the nodule.
- Esc and a close button exit too, as a timed animation.
- **Gesture-end detection:** the web layer gets pinch as Ctrl+wheel events with no "ended" phase. The
  native shell supplies the begin, changed and ended phases of magnify and scroll events (§8). The web
  fallback treats about 120 ms with no events as release.

---

## 6. Sidebars

- **Git history** (toggle): the commit graph of the current repository, with commit messages as nodes,
  parents as edges and branch lanes. It uses the same layout engine, so in timeline mode it is
  timestamp-aligned and scroll-synced with the chat columns, showing which conversation produced which
  commit. Clicking a commit opens its diff.
  - *Built (M8 part):* the repository is the one the chat in view worked in (a session's `cwd`, worktrees
    counted as their repository), or one picked. Commits link to the turn that made them: the sha a
    `git commit`/`cherry-pick`/`merge` call printed, else the commit's subject inside such a call's
    command, made while it ran (agents usually commit with `-q`). Linked commits show the chat; cards
    that committed show `⎇ sha`. In timeline mode the commits in the time span of the chats in view
    become rows of the canvas's timeline, so a commit sits between the turn that made it and the next.
- **Connections** (§2.2) and **Sources** (adapters, §1.4).

---

## 7. Non-chat trees

Any adapter that yields timestamped nodes appears as columns. The first two:

- **Markdown notebooks:** timestamped headings become a column, and entering a node opens the markdown
  editor at that heading. Edits made there save to the `.md` file, the source of truth, and the node
  refreshes. *Built:* `pt import markdown`, and `.md` files under the workspace are picked up (re-read
  when their mtime changes). Editing, deleting (and undo) write the file first; a note sent after the last
  section is appended as a new timestamped section. Opening the external editor at the heading is not
  built.
- **Git:** see §6.

Later sources: Jupyter or marimo runs, Zotero annotations, Lean proof attempts.

---

## 8. Architecture

```mermaid
flowchart LR
  subgraph NATIVE ["Native shell (Tauri 2, Rust)"]
    GES[Trackpad phases + haptics<br/>NSEvent magnify/scroll, NSHapticFeedbackManager]
    FS[File watch, JSONL store, blobs]
    IDX[SQLite: FTS5 + vectors + layout cache]
    PROC[Agent processes: ACP stdio, claude -p, codex]
  end
  subgraph WEB ["Web UI (React + TS)"]
    CANVAS[Canvas renderer<br/>DOM nodes in one transformed layer + SVG/Canvas wires, virtualized]
    LAYOUT[Lane layout + timeline rows<br/>pure functions, web worker]
    CHAT[Chat column: CodeMirror 6, markdown, KaTeX]
    EDIT[Code editor + runners]
  end
  EMB[Local models via OpenAI-compatible endpoint<br/>embeddings, summaries, re-rank]
  FS --> IDX --> LAYOUT --> CANVAS
  GES --> CANVAS
  CHAT <--> PROC
  IDX <--> EMB
```

- **Host: a Tauri app.** It is light, and only a native shell gives trackpad gesture phases and haptics
  (§4.5, §5). An Obsidian plugin is a later integration through the markdown adapter, not the host. The
  UI stays a standalone React package so it can also run as a Claude Code mod pane or a JupyterLab panel.
- **Own layout engine.** Columns and lanes are deterministic (git-graph style), so no general graph
  layout (ELK or dagre) is needed. Layout is a pure function of (tree, search state, timeline mode,
  visible columns), which keeps animation and tests simple.
- **Rendering:** nodes are DOM elements (crisp text, selectable, accessible) inside one CSS-transformed
  container. Wires are drawn on SVG or a canvas. Off-screen nodes are virtualized; beyond a node count
  **(measure)**, distant nodes fall back to a canvas drawing.
- **Local models** (summaries, embeddings, re-rank) go through one OpenAI-compatible endpoint setting.
  The default is a small local model, loaded only when needed (24 GB memory budget).

---

## 9. Milestones

| # | Deliverable | Done when |
|---|---|---|
| 1 | Store, plus Claude Code and ChatGPT-export importers, plus a CLI `pt ls/show/context` | `pt context <id>` reproduces the exact path; import → export round-trips |
| 2 | Static canvas: columns, lanes, node cards, pan/zoom, hover, click to full screen | 1,000-node import renders at 60 fps |
| 3 | Chat: send/receive through the plain `claude -p` binary, an Ollama model and one API; model dropdown; edit → branch | Switching model mid-chat produces a correct replayed branch with its transform recorded |
| 4 | Search: FTS5 + embeddings, pruning states, animated re-pack | Dead-twig rendering and density compaction on a 500-node corpus |
| 5 | Zoom-to-chat morph with native gesture phases; wires in the entered view | Continuous enter/exit with release snapping; feels like Mission Control |
| 6 | Sticky notes; `</>` code view and branch-to-editor | Dismissed sticky stays in the tree; tweaked agent code reruns under the same RunSpec |
| 7 | Timeline mode: rows, grid labels, scrubber with haptics | Columns entering view open the time gaps smoothly |
| 8 | Git sidebar; markdown-notebook adapter; ACP connections screen | Commit and notebook columns aligned in timeline mode |

---

## 10. Open decisions and risks

1. **Claude subscription path.** Plain `claude -p` + `--resume`/fork is clearly allowed but gives
   limited context control (no raw message edits). Raw edits on Claude need an API key. Show this
   per backend in the UI rather than hiding it.
2. **Replay fidelity across providers.** Thinking blocks, tool schemas and images differ between
   providers. Define the conversion rules per provider pair, test them, and always record what was
   changed.
3. **Summary quality and cost.** Hundreds of nodes need cheap, dense titles. Generate them lazily as
   nodes enter the viewport, with a small local model, and cache the result per node id (stable, because
   the store is append-only).
4. **Gesture fidelity on the web.** Without the native shell's phases, release detection is heuristic.
   Decide early whether the web build is supported or native-only.
5. **Timeline relayout stability.** Rows appearing as columns scroll in must not jump the content under
   the cursor. Anchor the relayout on the row under the cursor and animate everything else.
6. **Scale.** Large imports (thousands of chats) need virtualization and incremental indexing from day one.
7. **Privacy.** Everything stays local by default. API calls send only the context the user chose,
   which is visible in the turn-picker.

---

## 11. Findings from building milestone 1 (2026-12-06)

Checked against 90 real Claude Code sessions (33k message nodes).

1. **Core in TypeScript, not Rust.** The store, importers, context and index are a TS package run by Node 24
   (built-in `node:sqlite` has FTS5; no native dependencies). The CLI, tests, a web worker and a Node
   sidecar for the Tauri shell can share it. Port to Rust only if profiling says so.
2. **Ids are deterministic for imports.** ULID time = the event's timestamp; the random part is a hash of
   (adapter, source id). Re-importing is idempotent, and the same Claude Code line copied into a forked
   session gets the same node id in both trees (a basis for linking forks later).
3. **The source file is kept verbatim** as chunks (blobs), and nodes point to their line. Export is then
   byte-identical, and survives Claude Code deleting old sessions. Cost: the store is about the size of
   `~/.claude/projects` plus ~25 %.
4. **A tree is a session file, not a `sessionId`.** Forks copy earlier lines, `sessionId` included, into a
   new file, and a moved project leaves the same file under two project folders. Tree id =
   `cc_<file stem>~<hash of project folder>`.
5. **Most uuid-chain lines are not messages** (attachments, hook summaries, titles, request logs). They are
   pass-through links. `compact_boundary` starts a new chain via `logicalParentUuid` and becomes a
   compaction node; `context(n)` stops there, while the canvas still follows the full ancestry.
6. **Parallel tool calls break "context = ancestry".** One API message is written as a chain of lines,
   and each result hangs off the line of its own call; calls can also stream one at a time or mix both.
   Plain ancestry then misses results (1,552 false branches in the real data, and invalid replays). The
   importer chains every line of the message that is not an ancestor of its last line after it (calls,
   then results). The source parent is kept in `meta.source_parent`; a fix that arrives after a live
   import is a `meta` event with `parents`. Result: 0 false branches, the 11 real edit branches intact,
   every replayed Anthropic request well-formed.
7. **Logs can lack a tool result** (a call cancelled mid-batch). Replay inserts an explicit
   `[no result recorded]` error result and records it in the transform.
8. **The exact request is not reconstructible from message lines alone:** Claude Code injects reminders
   and attachments. `api-request-blob` lines hold what was sent; using them is a later fidelity step.
9. **Not yet checked on real data:** the ChatGPT importer (tested on a hand-made export with an edit
   branch, a code tool call and missing timestamps).

## 12. Findings from building milestone 2 (2026-12-06)

On the same data: 90 trees, 999 cards.

1. **A card is a turn**: a user prompt and everything up to the next prompt, split at branch points;
   a compaction boundary and its summary are one card. Collapsing whole linear runs into one node (§4.2)
   would make a 200-turn session a single card; that belongs to semantic zoom later.
2. **Rows are depth, not time.** A turn sits one row below its parent, so a branch starts beside the
   turn after its branch point (§4.1). Time order is timeline mode's job (§4.5).
3. **The main lane follows the child with the most descendants,** not the earliest. Otherwise every
   "API Error: computer went to sleep" stub kept the lane and pushed the real conversation one lane
   right each time (4 lanes → 2 in one session).
4. **Card ids are `tree/first-node`**: node ids repeat across trees by design (§11.2), and the
   duplicates made the layout loop. The layout also guards against repeated ids.
5. **Rendering:** cards are DOM, culled to 1.5 screens around the view; wires and dots are one SVG
   with zero size and `overflow: visible` (a world-sized SVG, ~39,000 × 15,000 px, crashed the tab).
   The view transform is written to the DOM directly; React re-renders only when the visible set or
   zoom band changes. Measured: ~70 fps sustained while panning and zooming over all 999 cards
   (worst frame 25–33 ms warm; 158 ms once, cold). Layout of all cards: 2 ms.
6. **Not done yet:** semantic zoom beyond "cards drop their text when far" (no expansion into
   individual messages), horizontal snap to the column grid (§4.4). Titles: a session's own
   (Claude Code's `ai-title`), and chats started here get one from a short Haiku call after the first
   reply (`aiTitle`); per-node summaries are §14.2.

## 13. Duplicate trees and sessions started by agents (2026-12-06)

1. **Duplicates were copies of the same conversation.** A fork or resume writes a new session file that
   starts with a copy of its original (2,313 shared messages in one case); a moved project leaves the same
   file under two project folders. Node ids are deterministic, so copies are the same nodes: trees
   sharing nodes now merge into one column, and a fork is a branch where it diverged. The primary tree
   is the one whose root line carries its own session id (a fork's copied root keeps the original's).
   91 trees → 84 conversations; 999 → 808 cards.
2. **Most 1-message sessions were started by agents, not by the user:** subagents (the Agent tool,
   `<session>/subagents/agent-<id>.jsonl`), headless `claude -p` runs (connection tests, jupyter-vybe's
   code generation). They hang off the turn that started them as side branches with dashed wires and
   a "↳ subagent" / "↳ claude -p" label, never taking the parent's lane:
   - subagent: exact, the Agent call's result records the agent id (26 linked);
   - `claude -p`: exact when a shell command running at the time contains the run's prompt (3);
     otherwise the shortest agent-like shell call (claude, pytest, vybe, jupyter, tests) running when
     the session began, shown as "claude -p?" (20; all landed on jupyter-vybe development turns).
   95 columns → 38.
3. **Left as columns:** headless runs nothing in the store was running at the time (jupyter-vybe's
   server called them on its own, 6 on 2026-11-28), and sessions the user started.
4. Session facts (file stem, entrypoint, cwd, root session ids, spawned agent ids) are stored as tree
   meta at import (`meta.cc`); re-importing adds them to existing stores.

---

## 14. Later: ideas to build (added 2026-12-07)

Not scheduled. Open questions are marked **TODO**.

### 14.1 Papers and manuscripts

The same canvas over a library of documents instead of agent chats, running on a library of connected
resources such as a Zotero library.

- **Nodes are pages, or section headings and subheadings.** Each manuscript is a column.
- **Citations are wires.** A citation is a branch wire from the citing node to the cited manuscript.
- **Citations not in the library** end in a placeholder leaf, **[not found in library]**. Clicking it
  opens a search pane: Google Scholar in an iframe, or a search of our own on some backend. That search
  reads the full citation from the bibliography section and looks it up automatically. One click adds
  the result to the library, and the leaf becomes the connected node.
- **In a large library, cited works are brought close** to the central, focused manuscript.
  **TODO:** decide how "central" is determined without moving the paper being read off the screen.
  Perhaps keep a static layout, optimised so that neighbours sit close together.
- **Sticky notes (§3.1)** either open an agent chat or are a plain annotation by the user.
  - An agent chat is given the paper and the selection as context, plus tools to open referenced papers.
  - **TODO:** decide between two buttons with their own shortcuts, or a "plain editor" entry in the model
    selector.
- **Built (2026-12-07), first step:** a Chats | Documents switch beside the search box. Documents are the
  PDFs under the workspace folder (five folders down; hidden and build folders skipped). The browser
  reads each PDF with pdf.js and sends its pages' text. The server stores the PDF as a tree, one node
  per page in a chain, each holding the page (its path and number) and its text, which search and an
  agent's context use. Cards show page thumbnails (when rich previews are on). In the chat view a page
  is drawn at the column's width with a pdf.js text layer over it, so ask | note, the persistent
  highlights and the composers work as in chats. Fields there default to the editor (the page nodes
  are the editor's). ⊕ in this view writes a markdown note, which is a document too. Not yet:
  sections as nodes.
- **Built (2026-12-08): citations as wires**, found locally (`/api/citations`, `citations.ts`). A
  document's reference list (from its last "References"/"Bibliography" heading, else its last 40 %) is
  searched for every other work's DOI and title (letters and digits only, so line breaks and hyphens
  don't matter; titles of 24+ characters). Works are the Zotero library's items (titles, DOIs and their
  PDFs, read from a copy of `zotero.sqlite`, deleted after), else the documents' own titles. A dashed
  wire runs from the page holding the reference to the cited document's first page (setting "Citation
  wires"). On a real library of 100 PDFs: 168 citations from 44 papers, 151 between documents both
  shown. Not yet: the [not found in library] leaf and its search, in-text citation positions, bringing
  cited works close.
- **Built (2026-12-08): links in a page.** A page's link annotations are a layer over its text: a URL
  opens in a new tab; an internal link (a citation, a section or figure reference) goes to its place,
  and hovering it shows a card with that strip of the target page (◫ opens it in the other half).
  Asking about a passage starts an agent given the whole document.
- **Built (2026-12-08): a page's figures, tables and equations as its preview.** Found in the browser
  from what pdf.js reads (`layout.ts`: text with fonts and places, drawing operations; ~12 ms a page,
  no model): a figure is the drawing grown from its "Figure n" caption (or a large captionless one), a
  table what lies between its caption and the next gap or heading, an equation a line set mostly in
  math fonts or ending in "(n)". A card shows their crops at the chat previews' sizes (two to four
  graphics tiled; equations stacked); a page with none is its first line only; a scan keeps the page.
  Only pages near the screen are read (`pagework.ts`): the cards on screen first, nearest the middle,
  then those within half a screen around; two at a time; a page scrolled away before its turn is
  dropped; layouts are kept on the server (`/api/doclayout`), so a page is read once. In an open page,
  hovering an equation boxes it with `</>`, which copies it as LaTeX: MinerU (local) reads that page
  once (~5–15 s) and the equation whose box overlaps it is taken (`eqocr.ts`, `/api/eqlatex`).

### 14.2 Summaries by an agent

- **A setting connects a local model, or a subscription agent, to summarise nodes** instead of titling
  them with their first line. It extends §4.2 and §10.3.
- Summaries are saved (in `derived`, keyed by node id), so they cost nothing to show again.
- Summaries are searchable, alongside the nodes' own text (§4.3).

### 14.3 Notebooks as trees

Moved to §18.

### 14.4 Moving nodes between branches

- **Fully editable trees:** a node can be dragged from one branch to another. These are Jupyter
  notebooks, the general markdown or manuscript editor, and local-model chats whose context can be
  rewritten.
- **Trees that can't be edited:** nodes can only be dragged *out*, which copies them or starts a new
  tree from that node, never *in*. These are a saved PDF in the library, or a remote chat whose context
  can't be rewritten.
- This breaks §4.1's "nodes can't be dragged" for editable trees only. The layout stays deterministic;
  a drag changes the tree, not the positions.

## 15. Work and Explore; the workspace folder (built 2026-12-08)

Two ways to use the canvas, chosen on the startup screen (a switch over the folder field) and then in
the top bar, left of the workspace's path:

- **Explore**: everything in the workspace folder, of the kinds the search box's filter allows (chats,
  PDFs, markdown notes, code and text files; any mix). For surveying: a big library, every session of a project.
- **Work**: a blank canvas (one fixed hint: "Open a document or chat to start"). The file list opens
  by default; it shows each folder's files and the chats that worked there. A click puts one on the
  canvas, hanging from the folder tree, which holds only the folders of what is open (a chain of
  otherwise empty folders shows as one node, `a/b/c`). A column's title drags left and right; × on
  hover takes it off. Nothing else shows.

The workspace keeps its state in `<root>/.prompt-tree/`, in plain files that read without the app
(after Obsidian's vault folder): `workspace.json` (what is open, left to right; the file list shown),
`notes/<chat or document>/<date> <question>.md` (each sticky note as markdown with front matter:
the passage, the page, the answer), and a README saying so. Several small files, not one: each
kind of thing gets its own, so one can be read, versioned or deleted alone. The note files are the
notes: every few seconds in Work (and on each save) what was changed there by hand is read back
first, then all are written out again. A note's file edited rewrites the note; a file deleted (or
marked `dismissed: true`) takes the note off the page, and a dismissed note has no file; a new file
in an item's folder with `passage:` (and `page:`) becomes a note there. An asked question's answer
is the agent's: an edit to it stays in the file, which is then left alone. `synced:` (a hash of the
body as written) is how an edit is told; `notes/index.json` lists the files written, so a deletion
is too. Explore never writes there.

**The list's ⋯ menu** (on every row: folders, files, chats): Rename (a chat's title; a file's name on
disk), Fork (a chat opens at its newest turn with its prompt set to branch, so the first send starts a
separate session, Claude Code's own fork; a file gets a copy beside it), Open in (Finder; a chat in its
own agent in a terminal, `claude --resume` or `codex resume`; a file in the system's default app),
Archive (chats; "Show archived chats" shows them again), Delete. A deleted row is a banner with Undo for
5 s (⌘Z too); only then does it go to the system's Trash (macOS's `trash`, so Put Back works): a file
or folder, or a chat's session files (each merged one, and Claude Code's subagent folder). In Explore a
column's title, which can't be dragged there, opens the chat at its newest turn.

**Moved folders.** Agents record the absolute folder a session ran in and never update it (Claude Code
in every line's `cwd` and in its project folder's name under `~/.claude/projects/`; Codex in
`session_meta`). A folder that is gone is looked for by name under home (`moved.ts`); one clear match
(the rest of the path exists there, not nested in another match, a project root preferred) is where
its chats now show and where they run. Found moves are kept in the store's `moves.json`, editable.

Every folder shows as it is (a chain of empty ones as one); each folder's row counts up from the
headers by the depth of what is under it, so a shallow folder sits just above its columns instead
of a long drop to headers that deeper folders elsewhere pushed down.

### 15.x Finding and doing things: the command palette (built 2026-12-10)

⌘K opens one field over everything: every chat, document and folder by name (fuzzy, word starts and
runs ranked first), and every action (new chat, Work/Explore, graph or columns, the file list, dark
mode, settings, connections, shortcuts, changing the workspace, each setting's switch). Empty, it lists
the actions and the twelve most recent chats. ⌘P is the same without the actions. Enter opens a chat
or document (in Work, also onto the canvas); a folder becomes the workspace.

### 15.y Live updates (built 2026-12-10)

The store reports each append; the server pushes `{ v, trees }` over `/api/events` (server-sent
events, a quarter second after the last change). The page re-reads the graph (gzipped, with an ETag),
and an open chat whose conversation changed reloads. A sweep every 5 s reads agents' session files
whose time changed and the workspace folders a page showed in the last 10 minutes, so a chat running in
a terminal or a file edited in another editor shows here within seconds.

### 15.w The shell, a terminal per chat (built 2026-12-10)

Each conversation has one persistent `$SHELL` process: `cd`, `export`, aliases carry from one command
to the next. A command after an earlier turn (a branch, a re-run) first goes to the folder that turn
left the shell in (`meta.cwd_after`). Commands that don't parse are refused before they run; one that
reads stdin gets `/dev/null`. Tab completes the last word (bash `compgen`: commands, then paths); ↑/↓
step through this chat's commands, then every shell field's. A command already run is a field in the
chat: edit it and ↵ to run it again where it first ran; its output and the node are replaced.
⌥⌘A / ⌥⌘E / ⌥⌘T switch a prompt field to an agent, the editor, the shell; ⌘. to the next (all
rebindable). In a script, the editor is a code field in the file's language, put into the file where
it is written (between parts, or at the end).

### 15.z One table of sources (built 2026-12-10)

`core/src/sources.ts` lists every kind of file read (Claude Code, Codex, markdown, scripts, PDFs):
which files, the tree id, how to read one, and for files edited here how to write, insert and remove a
part. A node's place in its file is `source.anchor`. Syncing, rewriting, deleting (with undo),
inserting and the document kind all go through it; a new file kind (notebooks, §18) is one entry.

### 15.aa Other agents' CLIs; importing; folded work (built 2026-12-10)

- **Import is a button.** Settings › Connections shows, for Claude Code, Codex and Gemini, an Import
  button (`POST /api/connections/import {id}`) that reads in every session of that agent now; the
  sweep keeps them up to date after that. A store run with `PT_NO_IMPORT` (the demo) refuses it, and
  its sweep follows only the files of chats it already has.
- **Gemini sessions** (`~/.gemini/tmp/<sha256 of folder>/chats/session-*.json`, prefix `gm_`): user
  prompts, replies with their thoughts, tool calls and results, info and error notes, chained in order.
  A session's folder is known from a run started here, or by hashing the folders of other chats.
- **Sending through the CLIs** (`cli/src/clis.ts`, models `codex/…`, `gemini/…`). A Codex or Gemini
  chat is continued at its end (`codex exec resume <id> -`, `codex exec fork` for a branch;
  `gemini --resume` where the installed CLI has it); anywhere else, a new session of theirs, given the
  conversation so far. `codex exec --json` events become the page's live steps (messages, reasoning,
  commands, file changes, to-dos); Gemini's `stream-json` likewise, or its plain text on older CLIs
  (then Connections suggests updating). The session file is read in every 2 s and when the run ends.
  Newer Gemini CLIs write `.jsonl` sessions under a folder named after the project (`.project_root`
  gives its path) and run headless only in folders the user trusted in Gemini; an untrusted folder
  is reported, not bypassed.
- **Fold an agent's work** (setting, on by default): in a reply, everything before the answer (its
  last message with text) folds under one ▸: tool calls and results, images it fetched for itself,
  thinking and notes along the way. The prompt, what it drew for the reader (charts, widgets,
  `run_and_show`) and the answer stay. Off: only runs of steps fold, as before. (`web/src/grouping.ts`)
- **Codex models** are the ones its own picker lists (`~/.codex/models_cache.json`, hidden ones left out),
  its configured default first.
- **Started from a note or a document**: at the end of one, an agent's send button sends (it doesn't
  fork): "starts here, reading everything above". The new session is drawn below what it was started
  from, in the same stream (`seeded_from`, for every agent); an agent's own setup turn (Codex's
  instructions) is hidden; no context chip (only a quoted selection gets a line); titled by AI from the
  prompt and the start of its context.
- **Live**: agents' session folders are watched (FSEvents, recursive), so a write shows in well under a
  second; the 5 s sweep stays as the fallback. A change to a chat started from the open one (or the one
  it started from) reloads the open chat.
- **Search** ranks: a match in the turn's or chat's title first (the whole query, then every word),
  then BM25 of the best message and how many of the turn's messages match; matches by meaning only come
  after all exact ones. The ranked list drops down under the search box (↑↓, Enter opens). The palette's
  matching is tiered (whole text, prefix, word start, substring, initials, a compact subsequence);
  scattered letters no longer match.
- **Editing is inline**: ✎ on a reply, or editing an element, turns that message into the rich editor
  in place (code: the code editor in its language); ⌘↵ saves (an agent's: a new branch), Esc cancels.
  There is no pop-out editor.
- **File links** in messages (an absolute path, `~/…` or `file://`, with `:line` or `#Lline`) open the
  file as a document in the side pane, at the part holding that line (`/api/openfile`); a PDF opens as
  a document, a folder becomes the workspace. An agent's setup turn is hidden even with automated
  events shown.
- **Every markdown file is a document**: a notebook (timestamped headings) as before; any other split at
  its headings (`doc.plain`, parts keyed by heading text). A file in the list not read in yet is read
  when clicked.
- **A chat started from a note carries on the note's column** (on the canvas, not a side branch); the
  "Continue…" bubble goes below it.
- **Access needs a token (as Jupyter)**: random at each start (or `PT_TOKEN`), printed in the address
  `http://127.0.0.1:<port>/?token=…` and kept in `<store>/auth/server.json` (600). Opening it sets a
  signed login cookie (HMAC with `<store>/auth/cookie_secret`, 600; HttpOnly, SameSite=Strict, named for
  the port, 30 days) and drops the token from the address; programs may send `Authorization: token …`.
  Otherwise 401 and a sign-in page; failed tries are slowed; secrets compared in constant time. Every
  request must name this machine as its host (DNS rebinding); pages can't be framed; no referrer.
  (`auth.ts`, `test/auth.test.ts`.)
- **Widgets and artifacts** (`pageOf`): a `show_widget` call, or a Claude artifact published
  (`publish_version`'s page; `publish_files`'s index.html on disk), is a page served at `/api/widget/…`
  with no network but script CDNs, shown in a srcdoc frame sized to its reported height (to 640 px); one
  longer than ~1100 px shows its top and opens full size in a viewer (with its claude.ai link, from the
  tool's result). The file list puts a ▸ on a chat that made any (`GraphTree.pages`), listing them under
  it (`/api/visuals`); Explore's cards show them as visuals. Artifacts made in claude.ai itself aren't on
  this computer and aren't listed.
- **Streaming**: a run's events reach the page a frame at a time (or every 50 ms when frames are held
  back), and a reply being written is drawn in blocks cut at blank lines outside code and display math
  (`mdblocks.ts`), so only the last block is parsed again as text arrives.
- **Codex turns** run through `codex app-server` (`codexbridge.ts`, detached like any turn; the installed CLI
  and its own sign-in), whose deltas give the text as it is written; its lines are `exec --json`'s, plus
  `item.delta`. A Codex without the app server falls back to `codex exec --json` (whole messages).
- **Following a run after a reload**: a new chat's run is labelled with its chat once its session is first
  read in (also after a restart), so `/api/live` names it and a page opened mid-turn follows its stream.
- **Prompt fields never go**: the field at a chat's end stays while a turn runs, emptied on send (the
  prompt goes back into it if the send fails); a new chat's field stays while its first turn runs, and what
  is sent then is queued for the chat once it opens.
- **Column placement**: the chat/document column stays centred (as it rests) while all that is shown, the
  text and notes in view, fits between the screen's left edge and the minimap, whatever the pointer does
  while zooming; once it doesn't, sideways scrolling and zooming move it only as far as brings an edge in
  (the left inside the screen, or the right clear of the minimap).
- **Zen**: the backdrop is white (black in dark mode); an agent's reply cards take that colour with no
  edge, as do documents, and PDF pages in dark Zen are fully inverted (white paper → black).
- **Bug reports**: a bug icon at the canvas's bottom right (not in Zen) opens GitHub's new-issue page
  filled in with a note on what to add, plus diagnostics: `/api/about` (versions, counts by source),
  the browser and view, and recent page errors with home folders and secrets cut. Nothing is sent
  until the user submits it on GitHub.
- **Icons by the model's maker** (`familyOf`): Codex/GPT → OpenAI, Claude, Gemini, Llama, Mistral, Qwen,
  DeepSeek, Grok; a chat with none of them gets a speech bubble. F and N work in chats and documents too
  (not while typing, nor under a dialog).
- **Math without delimiters** (`dollars.ts`): everyone's `$…$`, `$$…$$`, `\(…\)`, `\[…\]` and a line that
  is `[ … ]` (or `[`, `…`, `]` on lines of their own) render when KaTeX reads them. An agent's text also:
  `[ … ]` inside a sentence (display), and LaTeX written bare (inline), found only from a known command
  (`\frac`, `\alpha`, `\sum`…), grown over single letters, numbers, operators, groups and scripts; a word,
  a lone underscore (`file_name`, `_italic_`) or an unknown `\word` ends it.
- **Turns outlive the server** (`detach.ts`): an agent's turn runs detached through `/bin/sh`, its
  output, errors and exit code going to `<store>/runs/<id>.*`; the server follows the output file, and at
  start takes up every turn without an exit code. Stopping the server lists the turns still running.
- **Syncing two ways**: pages hear changes on `/api/events` and also ask `/api/changes?v&boot` every 10 s
  (and on focus, waking, coming online); a new server start or a version gap reads everything again. A
  run's stream that reconnects skips the events it already had. Sessions are read on change (watcher),
  every 5 s (sweep), and every 1–1.5 s while a turn of this server runs.
- **On screen** (Work, atop the file list): the canvas's columns; chats and shells get a circle: idle,
  running (`/api/activity`: a run here, a Codex turn open, or another agent's session ending in a prompt
  or tool call), new message (newer than when last opened or picked). Click: focus.
- **Effort and usage beside the model**: an effort menu for models that take one (Claude Code
  `--effort` low…max; Codex `model_reasoning_effort`, each model's own levels and default from its cache;
  the Anthropic API `output_config.effort`), kept per model in the browser and sent with each prompt. Two
  circles: this chat's context (tokens in its newest turn, of the window) and usage (Codex: the plan's
  limit, % used and when it resets; others: this chat's tokens, in the tooltip). From the agents' own
  files (`usage.ts`, `/api/usage`); Claude Code doesn't report its plan limits to other programs.
- **Chat icons**: each chat's agent (Claude, Codex, Gemini; for a chat run here, the agent of its newest
  reply), or a shell or an editor when it has no agent in it (`agentIcons.tsx`; `GraphTree.mode`, `by`).
- **Imports from the app**: Settings → Connections → Import reads an agent's sessions in (no terminal
  step). An empty store no longer crashes the server's first sweep.
- **Runs are the server's, not the page's**: each run is labelled with the chat and prompt it answers
  (`/api/live`); a chat opened (or the page reloaded) mid-run shows it and follows it from its first
  event. A turn that ends at the chat's end is shown by reading the chat again (its path runs down to
  the newest turn), not by rebuilding the view. The prompt field is always there: written while a turn
  runs, a prompt is queued under it and sent when it ends. A second send into a running chat is refused
  by the server, not started beside it; a Codex process left on the session is stopped if it has gone
  quiet. A Codex turn running unfollowed (a terminal, a restart) shows what it is doing, from the end
  of its session file (`/api/codexstate` `doing`). Entering a chat shows the copy fetched before, then
  always a fresh one. `\( \)` and `\[ \]` are math, as `$` and `$$`.
- **Half pane**: the column is as wide as full screen's (800) or all the pane has; the minimap peeks
  from under its edge. Zooming out can narrow it until the minimap fits beside it, then leaves.

### 15.ab Permissions (built 2026-12-14)
An agent never sits stuck or silently denied on a permission it would ask a terminal user for.
- **Questions in the chat.** Claude Code turns get `--mcp-config` with a small stdio MCP server
  (`permmcp.ts`) and `--permission-prompt-tool mcp__pt_perm__approve --permission-prompts host`. Codex
  turns (through `codexbridge.ts`) forward the app server's approval requests (`item/commandExecution/
  requestApproval`, `item/fileChange/requestApproval`, and the older `execCommandApproval` /
  `applyPatchApproval`). Both post to `/api/perm/ask` and long-poll `/api/perm/wait` (25 s); the server
  (`perms.ts`) emits `pt_permission` on the run's stream, so the live reply shows a card: **Allow once**,
  **Always allow** (Claude: adds the narrowest rule to the project's `.claude/settings.local.json`;
  Codex: `acceptForSession`), **Deny**. A server restart: the asker sees "missing" and asks again.
  No answer for a day: denied. "Always" never writes a rule for credential files, `.env`, `git push`,
  `sudo` or `rm -rf`, nor outside a known project folder (never the home folder).
- **Mode**, in the prompt bar, per agent (kept in the browser): Claude Code `--permission-mode` (Ask,
  Accept edits, Auto, Plan, Full access); Codex sandbox + approvals (Project settings, Read only, Ask,
  Auto, Full access); Gemini `--approval-mode`. Unset: the project's settings decide.
- **Settings per project** (the git root of the chat's folder): ⚙ opens the file in a JSON editor
  (validated; ⌘S saves; a new file starts as a skeleton of its keys; "Merge suggestions" adds the
  suggested rules, nothing removed).
  Claude Code: `<root>/.claude/settings.local.json` (its own). Codex: `<root>/.prompt-tree/codex.json`
  (`sandbox`, `approvalPolicy`, `config` overrides; given to `thread/start` / `thread/resume`).
  Gemini: `<root>/.gemini/settings.json` (its own). Suggestions: read/edit/write the project, read-only
  git and search, the project's build/test/lint commands; deny `git push`, `rm -rf`, `sudo`, each CLI's
  credential files, `~/.ssh`, `~/.aws`, `.env`. Each turn starts its agent anew, so a saved change
  applies from the next message; no process needs restarting. Not offered for a chat in the home folder.
- **Sending while a turn runs**: a send from the same node as a running turn waits for it, then goes
  on from the turn it wrote; a branch (a fork, an ask note) never waits. A send refused, or ending with
  no reply, is not shown as sent: its text goes back to its field, the reason above it.

### 15.ac Forks in the lists; copy; finding (built 2026-12-14)
- The chats list and the file tree show forks under their chat, to any depth (`forks.ts`): sessions
  copied from a chat and merged into it, under the turn they left from; chats seeded from a turn of
  another, under that one. Each has its own arrow and ⋯ menu (renamed on its own). A fork working in
  another folder is also listed there. "Active" (the canvas columns) is split into chats, documents,
  and scripts and files.
- Every card has a copy icon (top right, on hover; zen: only near it): its messages as markdown; a PDF
  page as MinerU reads it (text with `$…$` and `$$…$$` LaTeX), else its text layer.
- Finding in an open chat or document matches the words as a phrase (the last as typed so far), with
  nothing found by meaning only; the search across chats is as before.
- Canvas: off the timeline, each branch stacks its own cards (no rows shared across lanes).

### 15.ad One main line; deleting a fork (built 2026-12-17)
- **Main line** (`core/src/mainline.ts`, used by the canvas, the lists and the chat view): at a split the
  child with the most turns below it carries on (ties: the earliest). It is the column right under the
  title; forks stand beside it. A click on a chat's title or row opens the line's last turn. Decided
  before anything is hidden or folded, so neither changes it.
- A compaction folds only the turns of its own branch. One made in a fork stays beside the main line.
- A compaction never continues from a turn written after it (Claude Code can name one as its last
  preserved message); stored sessions with such a loop are repaired when the server starts.
- **Delete fork** (a fork's menu): hides that branch only, with undo; a turn written in it later shows it
  again. Its session file goes to the Trash only if it holds nothing but the fork and what other
  sessions also hold, and is never the chat's original.
- "Active" lists only what exists: deleted chats drop out, a session merged into a chat stands for that
  chat, and a new chat not sent yet is named by its draft.

### 15.ae Several agents in one chat; Run; the shell's own prompt; title menus (built 2026-12-18)
- **One line.** Sending at a chat's end goes on in line whatever it goes to; only a fork (the list's Fork,
  a send from an earlier turn, "+" for several models) branches. The prompt keeps the kind and model
  last picked in each chat (`pt.picks`) until another is picked.
- **Hand-overs** (`core/src/thread.ts`). An agent with sessions of its own (Claude Code, Codex, Gemini)
  that already has one in the chat, ending on the way to the turn sent from, is resumed and given only
  what it missed, in the message: `<since-your-last-reply ref="NODE">` with `<user_message>`,
  `<qwen_response model="…">` (one tag per model), `<shell_command cwd exit>` (command and output),
  `<note>`, and `<updated_shell_command>`/`<updated_note>` for what it saw that was rewritten or put
  in before it since. Without such a session, or if the chat was compacted since, a new session is
  given the chat from its latest compaction as `<prior-conversation ref="NODE">`. Local models and
  the API replay the path, tags left out, command outputs in. A transcript is cut to about 60% of the
  model's window: tool calls shortened, then the oldest turns left out, saying so.
- **On disk.** `ref` is the node the prompt follows in the chat, so the agents' own session files hold
  the chat's order. Read in, a session whose prompt has a `ref` joins that chat (`forest.ts`): its
  prompt hangs from the node (through deleted notes to their parents), its agent's own setup before
  it is dropped, a compaction it made since stays above it. The chat's own session stays primary.
  The tags are never shown, searched or titled. A note put in between two agents' turns moves the
  later prompt (meta `follows`).
- **Shown.** Replies from a model that is not the chat's own carry its label; in the side list each
  other agent of a line is a row under the chat ("qwen3: …", opens its newest turn), not a fork.
- **Run** on shell code an agent wrote puts the command in the chat's prompt as a shell command, for
  checking and ↵; it goes back to the chat's model after it runs. With text in the prompt it is a
  field of its own just above it. Drafts at a chat's end follow it as the chat goes on.
- **The shell** (`cli/src/shell.ts`): zsh and bash run as interactive login shells (the user's rc files,
  aliases, functions) reading NUL-separated commands from a `-c` loop; their prompt (precmd hooks, then
  `$PROMPT`; bash's PS1, expanded here before 4.4) is shown with its colours before each command and in
  the field, following `cd`. A shell whose rc files take over 8 s, or another shell, runs plainly
  with `$ `. Command output keeps its colours on screen; agents get it without them.
- **Canvas titles**: a right click opens the list's ⋯ menu; Delete puts "Deleted X. Undo" in the
  title's place (and the list's rows) for 5 s.

## 16. Graph mode

A button left of the top-right ones (on the canvas only) switches between columns (each chat or document
a column of its turns or pages) and a graph: one card per chat (its latest turn) or document (its first
page), anywhere on the canvas, wired by what links them. Wires: a branch or subagent started from
another chat (dashed), a side question or note (yellow), a citation between documents (dotted, arrow),
a file a chat read or wrote that is a document here (green, arrow; from the session's tool calls,
`/api/links`). Imports between scripts and notebooks join when those are documents.

Places come from a force layout (graphlayout.ts): linked cards pull together, all push apart, a folder's
cards gather; then no two overlap. It is deterministic, and kept per workspace by chat or document, so
a card once placed stays where it was; only new ones are placed (around the others).

**Physics** (setting "Graph physics", on by default; physics.ts): from those places the cards move on
their own until they settle, and the settled places are kept. Linked cards pull together on springs,
all push apart and never overlap; each group of linked cards (mostly a chat and its forks) is a
cluster, and all chats with no links are one cluster; clusters push each other apart as wholes. A
card dragged by its title is held under the pointer, pulls its links along, and stays where it is
dropped (pinned, per workspace); a double click on its grip lets it go. Off: the layout above, and a
dragged card moves alone.

The list beside it: a click on a chat pans smoothly to its card (at the zoom the view is at, unless
that is too far out to read it); hovering a row draws its card on a light patch. (In columns, too.)

## 17. Scripts and other text files (built 2026-12-09)

Any text file a language is known for (`script.ts`: Python, C/C++, CUDA, JS/TS, Rust, Go, Java,
Kotlin, Scala, Swift, C#, PHP, Dart, R, shell, CSS, Julia, Ruby, Lua, MATLAB; and as one node each:
JSON, YAML, TOML, SQL, HTML/XML, LaTeX/BibTeX, Makefile, Dockerfile, plain text, …) is a document:
a column whose nodes are its **top-level scopes** in file order. A scope is a function, a class or
another top-level block, with the comments and decorators right above it; the code between two
definitions (imports, constants, a script's main lines) is one node. How a scope ends depends on the
language: the next line at column 0 (Python), where its braces close (C-like, R, shell), a line that
is just `end` (Julia, Ruby, Lua, MATLAB). A small lexer skips strings and comments, so a brace or an
unindented line inside a docstring doesn't count.

- **Editable by default.** In the chat view each scope is a CodeMirror field filling the card to its
  rounded edges (like a PDF page), syntax-highlighted; a click puts the cursor there and typing goes
  straight into the file (after 0.7 s still, or when the field is left). The file is the source of
  truth, as with markdown notebooks (§7): the scope is rewritten in the file, then the file is read
  again. A node's id is its scope's name (code between: the name of the scope before it), so editing a
  function keeps its node and its notes.
- **Cards** show the scope's first lines, highlighted: the signature and the docstring (at most 9
  lines). The title is the signature (the first line that isn't a comment, decorator or docstring).
- **Found** where markdown notebooks are (up to 600 under the workspace in Explore; each when its
  folder is listed in Work); files over 1 MB or binary are left out. The search filter has
  "Code & text files".
- **Shell turns** are drawn white on black on the canvas too, as in the chat view.

Not yet: nested scopes as their own nodes (a long class as a branch of its methods); a new scope typed
in the composer under a node (today the composer under a script still writes a note); a file
created from the app.

## 18. Notebooks (planned)

A notebook is a document whose nodes are cells, in one interface with the rest: no separate Jupyter
server to start, as in VS Code.

**Files.** `.ipynb` (read and written with its JSON, outputs kept; cell ids are node ids), marimo
`.py` notebooks (`@app.cell` functions; marimo's own file format), and percent scripts (`# %%` cells
in a `.py`, VS Code's and Jupytext's convention). The last is the cheapest: §17's script editor with
cells as scopes plus a Run button.

**Running code: find the environment, start a kernel, talk to it.**
- **Environments**, in the order VS Code's Python extension prefers them: the workspace's own
  (`.venv/`, `venv/`, `.conda/`, a `uv` project's `.venv`, a Pixi env), then the active one
  (`$VIRTUAL_ENV`, `$CONDA_PREFIX`), then conda's (`conda env list --json`; also `~/miniforge3/envs`,
  `~/mambaforge/envs`, `~/anaconda3/envs`, `~/miniconda3/envs`), pyenv's (`~/.pyenv/versions`), Homebrew's and
  `python3` on PATH. Each is a Python binary; `python -c "import sys, ipykernel"` says whether it can
  run cells. Julia (`IJulia`) and R (`IRkernel`) kernels come from `jupyter kernelspec list --json`
  when installed.
- **The kernel picker** is the composer's second dropdown (§2.1, already split as kind | option):
  kind "Notebook", option the environment. The choice is kept per notebook (`.ipynb`: its
  `metadata.kernelspec`; others: `.prompt-tree/workspace.json`).
- **Starting it:** the server runs `python -m ipykernel_launcher -f <connection file>` in that
  environment and speaks the Jupyter messaging protocol over ZeroMQ, as VS Code does
  (`zeromq` npm package; `execute_request`, then `stream`, `display_data`, `execute_result`, `error`
  on IOPub). A Python bridge (`jupyter_client` over stdio) is the fallback if the native package won't
  build. No Jupyter server, no browser tab, no token.
- **Missing ipykernel:** one button runs `<python> -m pip install ipykernel` (or `uv pip`/`conda
  install`), shown as the command it will run; never without the click.
- **marimo:** its own runtime (`marimo` installed in the environment), which keeps its reactive
  re-runs; prompt-tree shows its cells and outputs.

**One kernel per notebook, all branches share it** (§14.3 as first written): running a cell on a
branch runs it in the same process, so a branch is an experiment on the shared state, not a separate
copy. Outputs are stored on the cell's node (images, HTML, tables, charts: the existing previews) and
written back into the `.ipynb`.

**Branching** — open; two candidates:
- **From data dependencies (my recommendation):** a cell's parent is the latest cell it reads a name
  from (marimo already computes this; for Jupyter, a defined/used-names analysis, as ipyflow does). A
  shared setup becomes the trunk and two experiments that use only it become separate branches, with
  no extra decision.
- **Where the user put them** (the first version of §14.3): the order and branches are the user's;
  dependencies are drawn as dashed lines only. Editable through §19.

## 19. Editing a tree's structure (proposed)

- **Edit mode per item.** A pencil on a column's title (on hover). While on: a click selects instead
  of opening (shift-click a range); dragging a card, with what hangs below it, onto another card moves
  it under that card; dropping it between two cards puts it there; clicking a wire cuts it, so a new
  branch starts at that card. Esc or ✓ leaves. Outside edit mode nothing moves.
- **Edits are changes to the automatic structure,** so "Reset to automatic" is always there. They are
  kept in the file, invisibly: Jupyter cell metadata (`prompt_tree.after: <cell id>`), an HTML comment
  under a markdown heading (`<!-- pt: after "setup" -->`), a comment line in a script; marimo has no
  cell metadata, so its go in `.prompt-tree/`.
- Which trees: as §14.4 (files and local-model chats move freely; PDFs and remote chats only copy out).

## 20. Splitting markdown (proposed)

Today a markdown file is nodes only at timestamped headings (§7). Any `.md`:
- Split at the highest heading level that gives at least two sections; split a section further at its
  subheadings only if it is long (over about a screen) and has at least two.
- Text before the first heading is its own node; very short sections merge into the one before.
- One chain by default (sibling headings are reading order, not alternatives); branches come from
  §19's edits.

## 21. Other file types (recommended next)

In order of use to a researcher, each reusing §17's editor or §2.5's previews:
1. **Jupyter and percent scripts** (§18).
2. **LaTeX** (`.tex`): nodes at `\section`/`\subsection`; cards preview the section's display equations
   rendered (KaTeX, as chats do); `\input`/`\include` and `\cite` keys as wires to other documents (the
   cited PDF when its BibTeX key or DOI matches the library, §14.1).
3. **Data files** (`.csv`, `.tsv`, `.parquet`, `.json` lines): one node; the card a table preview of the
   first rows, the chat view a scrolling table.
4. **Images and figures** (`.png`, `.svg`, `.pdf` figures in a repo): one node each, shown as the image;
   wired to the script that wrote them (from the chat's tool calls, §16).
5. **Typst, reStructuredText, Org**: headings as nodes, like §20.
6. **Lean, Coq**: top-level declarations as scopes (§17's `text` family today).

Graph mode (§16) gains from these with no new code: a script a chat edited is wired to it already
(green); imports between scripts (`import x`, `#include "x.h"`, `using X`) and `\input` become wires
once read.
