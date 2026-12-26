# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- Left of the checks at 3f5095d ([the report](https://github.com/albertwujj/agent-term/issues/56)), to which `stable/windows` was moved without it, as the user decided. By the agent, where Codex reaches its service: with Codex in the panel, started from AgentTerm's start line, a press on a document's path brings the window forward with the document and the terminal beside it. A long address in a code block of Codex's, and one in its prose: each row of it is underlined from any other, and a press on the last row opens the whole address. Where Codex does not reach it, the report says so, and this stays.

- No line is lost where output goes on during a change of width, and no turn with tool output is there twice after one, however long its rows are (`src/regrid.js`, `src/repaint.js`, #58). A few rows of such output, laid out for the other width, may be left right above the screen's first block. By the agent:

  1. `npm test`, and from `test/e2e/` `width-copies.mjs`, `column-widths.mjs` and `chrome-panel.mjs`.
  2. On Windows, with Claude Code and several turns that ran commands, of which some print rows wider than the terminal, a document opened and closed ten times, some of them while tool output is at the top of the screen, in a wide window and in one of about 120 columns. In the whole scrollback each message of the user's and each answer is there once. If one is not, the report has the recording.

- The Chrome panel is in one Chrome window at a time, and a link brings the tab that has its page over from another window (`src/chrome-panel/one-panel.js`, `openLink` in `panel.js`). By the agent, the extension loaded again first if the panel asks for it:

  1. `npm test`, and from `test/e2e/` `chrome-panel-one.mjs` and `chrome-panel-follow.mjs`.
  2. In Chrome, with two windows and two sessions: the panel open in the first with one session, then opened in the second. It closes in the first, the second has the terminal, and Claude Code does not print its screen again. Give back, and the terminal is in its AgentTerm window.
  3. A page with a half-written text in the window without the panel, and a link to it clicked in AgentTerm: its tab moves beside the terminal with the text in it, that Chrome window comes to the front, and the page is not open twice.

- A command that Claude Code left running in the background is not stopped without a word (`underway` in `src/main.js`, [auto-hide.md](auto-hide.md#work-under-way)). By the agent:

  1. `npm test`, and from `test/e2e/` `restart-on-current-code.mjs`, `unhide-older-code.mjs`, `live-cap-underway.mjs` and `quit-before-shell.mjs` (a window closed right after it opened starts no shell; one started then crashed the app).
  2. On Windows, a window with Claude Code that started `sleep 600` in the background and is idle. With a commit to `src` made since the window started, in a clone of the agent's own, **Restart on the new code** says that a restart stops the command and asks once more, and the command goes on until that is pressed. Another such session, its window closed and then picked: its window comes back as it was, with the command running.

## stable/mac

No entries.
