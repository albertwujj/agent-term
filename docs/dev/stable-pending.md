# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- After a change of width, no turn is there twice in a window of about 120 columns either (#58), and no line where a CLI goes on printing on the way to the Chrome panel and back (#64) (`src/regrid.js`, `src/repaint.js`). A few rows of tool output, laid out for the other width, may be left right above the screen's first block. By the agent:

  1. `npm test`, and from `test/e2e/` `width-copies.mjs` and `column-widths.mjs`; on Windows itself `chrome-panel.mjs`, three times. If one is not clean, the report has a recording of what the terminal read, with its times.
  2. On Windows, with Claude Code and several turns that ran commands, of which some print rows wider than the terminal, a document opened and closed ten times, some of them while tool output is at the top of the screen, in a wide window and in one of about 120 columns, and once more while the machine is busy. In the whole scrollback each message of the user's and each answer is there once. If one is not, the report has the recording.

- What comments on a web page names the agent: **Comment to agent**, **Send to agent**, **Send all 2 to agent** (`src/chrome-panel/page.js`, `box.js`). By the agent: `npm test`, and on Windows itself `chrome-panel-page-comments.mjs` with `AGENT_TERM_SHOTS` set to a folder. In its pictures `page-button.png`, `page-box.png`, `page-waiting.png` and `page-narrow.png` no word is cut off, at the display's own scaling.

- A window closed right after it opened starts no shell; one started then crashed the app (`pty-start` in `src/main.js`). By the agent: from `test/e2e/` `quit-before-shell.mjs`, and on Windows a new window closed within its first second, a few times: no error is shown, and no process of it is left.

## stable/mac

No entries.
