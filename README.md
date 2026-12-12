# prompt-tree

![The explorer: every chat as a branching column](docs/screenshots/explorer.png)

See all of your conversations, research, documents, and notes in one interface. Never lose any time or ideas again. Optimized for exploration, versatility, and intuitiveness.

Local-first: your Claude Code sessions, ChatGPT exports and PDFs, kept in a store on your own disk.

```bash
pnpm install && pnpm build
pnpm pt serve                       # prints the address to open, with its access token
```

Needs Node 24+. To bring in your Claude Code, Codex or Gemini CLI sessions, open Settings → Connections and
click **Import** beside the agent; after that they stay in sync as the agents write them. (A ChatGPT export
is read in from the terminal: `pnpm pt import chatgpt ~/Downloads/conversations.json`.) Design notes are in [SPEC.md](SPEC.md).

## Chats and documents

The same canvas shows chats or documents. A PDF becomes a column of pages, and you can annotate and ask about a page like any other turn.

![Documents view, dark mode](docs/screenshots/documents.png)

## Annotate and fork

Select a passage to ask about it or note it. The answer hangs beside the highlighted text. Branch any turn to another model, and the fork stays on the tree.

![An asked passage and a fork](docs/screenshots/annotate.png)

## Timeline

Rows follow the clock, so chats from the same hours line up side by side.

![Timeline view](docs/screenshots/timeline.png)

## Minimap

A rail of the whole chat, with plots and equations, beside the open conversation.

![Chat with minimap](docs/screenshots/minimap.png)

## Half pane

Open a chat beside the explorer and keep navigating.

![Half pane and explorer](docs/screenshots/half.png)

## Fuzzy search

Matching turns stay and the rest collapse to lines. In a chat, the search filters that chat and highlights the matched words.

![Search filtering the tree](docs/screenshots/search.png)

---

Screenshots are made from a synthetic demo store: `node docs/demo/make-demo.ts <store> <pdf dir>`, then `node docs/demo/shoot.ts <chromium> <url> <out> <profile>`.
