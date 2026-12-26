# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- A document, a review or another page of the window's own, pressed in the Chrome panel, opens in the window with the terminal beside it, and the panel is left with **Take back** ([chrome-panel.md](chrome-panel.md#what-else-the-text-is)). A path or a web address that a CLI broke over rows is underlined on all of its rows and opens whole from any of them, also as Codex 0.180 marks and breaks them (`src/broken-address.js`, `src/panel/links.js`). By the agent, with a Chrome profile of its own:

  1. `npm test`, and `chrome-panel-text.mjs`, `chrome-panel-views.mjs` and `md-column-terminal.mjs` from `test/e2e/` where a Chrome is there for them.
  2. On Windows, with Claude Code and then Codex in the panel, started from AgentTerm's start line: a press on a document's path brings the window forward with the document and the terminal beside it, and a press on a `review://` link does so once the review is rendered. The CLI prints no line twice for it, and typing goes to the terminal. **Take back** in the panel has the terminal there again.
  3. A path that names no file is said to be missing in the panel, and the window stays where it was.
  4. In the panel, a long address in a code block of Codex's, and one in its prose: each row of it is underlined from any other, and a press on the last row opens the whole address.

- What a CLI says is in the terminal once, whatever changed the width: the window, a document or a review beside it, or the Chrome panel (`src/regrid.js`, `src/repaint.js`; #52). The underlines are made anew when rows are taken out (#51). By the agent:

  1. `npm test`, and `width-copies.mjs`, `column-widths.mjs`, `review-resize-repaint.mjs` and `md-column-terminal.mjs` from `test/e2e/`.
  2. The case of #52, with a document and with a review, in 1920 px and in one side at 175%: no line of the answer twice while the view is open, nor after it closes. Then the window made narrower and wider by its edge, with Claude Code idle and while it writes: no line twice, and none missing.
  3. The case of #51, two trips: each underline is under its link.
  4. A shell with no CLI, where ConPTY prints the screen again by itself: after `seq 200`, a document opened and closed, and the window made narrower and wider, leave every number once.
  5. A comment that waits on a line of the answer stays on that line when a document opens and closes. One that comes back from Chrome is there also when a document is opened right after **Take back**.

- A session picked in a window's picker comes forward where its terminal is ([chrome-panel.md](chrome-panel.md#picked-in-a-picker)). By the agent, with a Chrome profile of its own and its window on the screen:

  1. `npm test`, and `chrome-panel-pick.mjs`, `chrome-panel-picker.mjs`, `chrome-panel-follow.mjs` and `auto-hide.mjs` from `test/e2e/` where they can run.
  2. On Windows, two sessions in one panel, each beside a page of its own. Close the window of one, open another window and pick that session: Chrome comes in front of AgentTerm, not only its taskbar button flashing, on that session's tab, and the picker's window closes. The session's window has no taskbar button. The same with Chrome minimized.
  3. Close the other session's window as well, so that a new one opens on its picker, and pick either session there: Chrome comes forward, and that window stays, on its picker.
  4. **Give back** on a session whose window is closed: the window comes to the front with the terminal. Picked after that, the window comes forward and not Chrome. With **Take back** pressed and the window left open, Chrome does.
  5. Close the panel with a session's window closed: the window stays away, and the picker brings it.

## stable/mac

No entries.
