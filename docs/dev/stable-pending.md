# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- The field in the box for a comment on a web page has its border and its glow whole, at any scaling (#67, `src/chrome-panel/box.html`, `page.js`). By the agent: `npm test`, and on Windows itself `chrome-panel-page-comments.mjs` with `AGENT_TERM_SHOTS` set to a folder, at 100% and with Chrome at the display's own scaling, as last time. The test passes at both, and in `page-box.png`, `page-waiting.png` and `page-narrow.png` the field is whole.

## stable/mac

No entries.
