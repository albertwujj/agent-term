# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- Left of the checks at 3f5095d ([the report](https://github.com/albertwujj/agent-term/issues/56)), to which `stable/windows` was moved without it, as the user decided. By the agent, where Codex reaches its service: with Codex in the panel, started from AgentTerm's start line, a press on a document's path brings the window forward with the document and the terminal beside it. A long address in a code block of Codex's, and one in its prose: each row of it is underlined from any other, and a press on the last row opens the whole address. Where Codex does not reach it, the report says so, and this stays.

- No line is lost where output goes on during a change of width, and no turn with tool output is there twice after one, however long its rows are (`src/regrid.js`, `src/repaint.js`, #58). A few rows of such output, laid out for the other width, may be left right above the screen's first block. By the agent:

  1. `npm test`, and from `test/e2e/` `width-copies.mjs`, `column-widths.mjs` and `chrome-panel.mjs`.
  2. On Windows, with Claude Code and several turns that ran commands, of which some print rows wider than the terminal, a document opened and closed ten times, some of them while tool output is at the top of the screen, in a wide window and in one of about 120 columns. In the whole scrollback each message of the user's and each answer is there once. If one is not, the report has the recording.

## stable/mac

No entries.
