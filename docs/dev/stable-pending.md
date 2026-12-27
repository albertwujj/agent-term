# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **One bar on screen counts what waits, with Send, To prompt and Discard, and says when output is paused; with only the terminal on screen it is a row over its first one** ([md-editing-design.md](maintainer/md-editing-design.md#what-waits-is-the-same-in-every-bar-2026-12-27)). By the agent, without the user: at the machine's own display scaling and at 100%, look at `waiting-bar.mjs`'s pictures (`AGENT_TERM_SHOTS`) for a button or a count that is cut off or covered, the one of the small window with "Discard all 3?" above all. In the pictures of the terminal alone (`terminal`, `terminal-hover`), the row ends where a line of text begins, with no line cut through and no strip of one showing at its edges, at both scalings and with the text a few steps larger and smaller; the title over it is whole; and with a document rolled up, a press beside the buttons brings it back. The tests are `npm test`, `waiting-bar.mjs`, `review-column.mjs`, `md-column-terminal-comment.mjs`, `md-table-fullscreen.mjs`, `queued-comment-return.mjs`, `freeze-focus.mjs`, `restart-on-current-code.mjs`, `chrome-panel-surface.mjs` and `chrome-panel-comments.mjs`.

## stable/mac

No entries.
