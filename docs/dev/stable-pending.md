# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

By the agent, without the user:

- **What was said for a wide terminal is laid out as before when it is that wide again, tables included.** ConPTY prints the screen it has on a change of width, before the CLI does, so what is looked for and put back is not the same as on macOS. In the Windows app, with a real Claude Code session whose last reply has some 35 paragraphs and three tables, one with cells of several lines: open a document beside the terminal and close it, then the same with the Chrome panel, twice over. After each return the reply reads as it did before the first switch, row for row, with nothing missing. While it is narrow, nothing is there twice but, at most, one row of a table. Then ask for one more paragraph and a table while a document is open, and close it: all of it is there. In WSL, `npm test`, and `width-copies.mjs`, `view-switch.mjs`, `review-resize-repaint.mjs`, `md-column-terminal.mjs`, `chrome-panel-text.mjs` and `chrome-panel-views.mjs`.
- **`test/remove-sessions.js` takes your sessions out of the user's picker** (#108), run in WSL with `--data` and Windows' own data folder, while windows are open. Do it last, with the sessions of these checks.
- **A path that a CLI broke inside its extension is one path** (`comment.m`, then `js:115` in the next row). `wrapped-path-line.mjs` in WSL, and a click on such a path in the Windows app.

## stable/mac

By the user:

- **Whether this rule is right**, in [development.md](development.md#record-what-a-pointer-waits-for): a check that only the user can make, and that is the same on both platforms, is listed here alone and holds both pointers.
