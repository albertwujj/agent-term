# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- A document, a review or another page of the window's own, pressed in the Chrome panel, opens in the window with the terminal beside it, and the panel is left with **Take back** ([chrome-panel.md](chrome-panel.md#what-else-the-text-is)). A path or a web address that a CLI broke over rows is underlined on all of its rows and opens whole from any of them, also as Codex 0.180 marks and breaks them (`src/broken-address.js`, `src/panel/links.js`). By the agent, with a Chrome profile of its own:

  1. `npm test`, and `chrome-panel-text.mjs`, `chrome-panel-views.mjs` and `md-column-terminal.mjs` from `test/e2e/` where a Chrome is there for them.
  2. On Windows, with Claude Code and then Codex in the panel, started from AgentTerm's start line: a press on a document's path brings the window forward with the document and the terminal beside it, and a press on a `review://` link does so once the review is rendered. The CLI prints no line twice for it, and typing goes to the terminal. **Take back** in the panel has the terminal there again.
  3. A path that names no file is said to be missing in the panel, and the window stays where it was.
  4. In the panel, a long address in a code block of Codex's, and one in its prose: each row of it is underlined from any other, and a press on the last row opens the whole address.

## stable/mac

No entries.
