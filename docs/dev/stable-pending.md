# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- No line is there twice where a CLI goes on printing on the way to the Chrome panel and back (#64, `src/repaint.js`). By the agent: `npm test`, and on Windows itself `chrome-panel.mjs`, five times. Then, with Claude Code after a few turns whose output is wider than the terminal, a document opened and closed six times: every message and answer is there once. If one is not clean, the report has a recording of the change, as the last one had.

- What comments on a web page names the agent: **Comment to agent**, **Send to agent**, **Send all 2 to agent** (`src/chrome-panel/page.js`, `box.js`). By the agent: `npm test`, and on Windows itself `chrome-panel-page-comments.mjs` with `AGENT_TERM_SHOTS` set to a folder. In its pictures `page-button.png`, `page-box.png`, `page-waiting.png` and `page-narrow.png` no word is cut off, at the display's own scaling.

## stable/mac

No entries.
