# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **One bar on screen counts what waits, on the terminal, in the document or the review that is open though rolled up, and in Chrome, and its Send, To prompt and Discard take all of it** ([md-editing-design.md](maintainer/md-editing-design.md#what-waits-is-the-same-in-every-bar-2026-12-27)). The bar itself, with "Output paused" and the row at the terminal's top, was checked at 2ac9729; since then it also names what is not on screen, and what waits and "Output paused" are each in a frame of their own, amber and blue, which in Chrome's panel are two rows over the text. "Output paused — Esc, right-click or click here to resume" is one button. By the agent, without the user:
  - At the machine's own display scaling and at 100%, in the pictures of `waiting-bar.mjs`, `send-all.mjs` and `chrome-panel-surface.mjs` (`AGENT_TERM_SHOTS`), no frame, count or button is cut off or covered, and no letter of "Output paused · new output waiting — Esc, right-click or click here to resume" (#81).
  - With real Claude Code and Chrome's panel, once: a comment on a document in the window and one on the terminal in the panel, sent from the panel, reach Claude in one message, each once, and neither is left waiting. The terminal stays in the panel.
  - The tests: `npm test`, `waiting-bar.mjs`, `send-all.mjs`, `md-column-view.mjs`, `review-column.mjs`, `md-column-terminal-comment.mjs` (#82), `queued-comment-return.mjs`, `chrome-panel-send.mjs`, `chrome-panel-surface.mjs` and `chrome-panel-comments.mjs`.

## stable/mac

No entries.
