# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **One bar on screen counts what waits, on the terminal, in the document or the review that is open though rolled up, and in Chrome, and its Send, To prompt and Discard take all of it** ([md-editing-design.md](maintainer/md-editing-design.md#what-waits-is-the-same-in-every-bar-2026-12-27)). The bar itself and the row at the terminal's top were checked at 2ac9729; since then it also names what is not on screen, and has an amber frame. By the agent, without the user:
  - At the machine's own display scaling and at 100%, in the pictures of `waiting-bar.mjs`, `send-all.mjs` and `chrome-panel-surface.mjs` (`AGENT_TERM_SHOTS`), no frame, count or button is cut off or covered.
  - With real Claude Code and Chrome's panel, once: a comment on a document in the window and one on the terminal in the panel, sent from the panel, reach Claude in one message, each once, and neither is left waiting. The terminal stays in the panel.
- **"Output paused — Esc, right-click or click here to resume" is a pill at the top of the terminal, in the middle, and a right-click in Chrome's panel does what one in the window does** ([md-editing-design.md](maintainer/md-editing-design.md#what-waits-is-the-same-in-every-bar-2026-12-27)). By the agent, without the user:
  - At the machine's own display scaling and at 100%, in the pictures of `waiting-bar.mjs`, `md-column-terminal-comment.mjs` and `chrome-panel-surface.mjs`: the pill is whole, no letter of it is cut (#81), and no line of the terminal is cut through beside it.
  - In Chrome's panel, a right-click on a word types it into the prompt, and Chrome's menu does not come. On Windows the menu is asked for as the button comes up, on the Mac as it goes down, so this one is worth a real press where the agent can give one.
- The tests for both: `npm test`, `waiting-bar.mjs`, `send-all.mjs`, `md-column-view.mjs`, `review-column.mjs`, `md-column-terminal-comment.mjs` (#82), `terminal-right-click.mjs`, `freeze-focus.mjs`, `queued-comment-return.mjs`, `chrome-panel-send.mjs`, `chrome-panel-surface.mjs` and `chrome-panel-comments.mjs`.
- The README’s smaller screenshots, linked demo and section order can move with the changes above. They need no additional Windows checks.
- The README and Chrome guide describe starting a session from a page. Move them with the Chrome panel change once the agent has checked that the first prompt includes the page link.

## stable/mac

- The README and Chrome guide describe starting a session from a page. Move them with the Chrome panel change once the agent has checked that the first prompt includes the page link.
