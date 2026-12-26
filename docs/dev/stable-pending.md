# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- Left of the checks at 3f5095d ([the report](https://github.com/albertwujj/agent-term/issues/56)), to which `stable/windows` was moved without it, as the user decided. By the agent, where Codex reaches its service: with Codex in the panel, started from AgentTerm's start line, a press on a document's path brings the window forward with the document and the terminal beside it. A long address in a code block of Codex's, and one in its prose: each row of it is underlined from any other, and a press on the last row opens the whole address. Where Codex does not reach it, the report says so, and this stays.

- No line is lost or left twice by a change of the terminal's size: in a shell whose prompt wraps at the new width (`src/conpty-screen.js`, #55), for a new height alone with a CLI that has its cursor above its last rows (`src/rows-below-cursor.js`, #54), and with tool output among what Claude Code prints again (`src/repaint.js`, #58). By the agent:

  1. `npm test`, and from `test/e2e/` `width-copies.mjs`, `column-widths.mjs` and `review-resize-repaint.mjs`.
  2. On Windows, in a shell with no CLI, 200 numbered lines and a prompt long enough to wrap beside a document: a document opened and closed twice, and the window made lower and higher. Each number is there once.
  3. On Windows, with Claude Code and a list of 45 lines above its prompt: only the window's height changed, lower, back, and higher than it was. Each line is there once after each. (In a session shorter than the screen Claude Code clears the shell's lines above it itself.)
  4. On Windows, the steps of #58, three times: each line of the last answer is there once with the document open, and once more after it is closed. If one is not, the report has the recording.

## stable/mac

No entries.
