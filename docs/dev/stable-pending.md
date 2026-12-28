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
- **On a web page that no session has, a row at the top of Chrome's panel starts Claude Code or Codex on it with one click** ([chrome-panel.md](chrome-panel.md#a-session-started-on-the-page)). The line with the page's title goes through the shell in WSL, and the new window opens through the launcher, neither of which the Mac has. The README and the Chrome page tell of it. By the agent, without the user, with real Claude Code and any public pull request:
  - With a session in the panel, open the pull request in a tab of its own. The row is there, whole at the machine's own display scaling. `claude` opens a window that does not come in front of Chrome, the panel goes to it, and the prompt has `Web page`, the address and the title, unsent. What is typed next follows it, and after Enter the session is named by the title and that.
  - A link opened from another app, with Chrome behind it, gets the row too, while one opened in a new tab from a page of the session stays with that session. On Windows, Chrome may say that it came to the front at another moment than on the Mac.
  - The row's `picker` opens a new window's picker in the panel, with the row still there. After Esc and a `cd` in the shell, the row names the folder gone to, and `codex` starts in it, in that window. With real Codex, if it is there, it has the text as its first message and says that it waits.
- **The tabs of a session are in a Chrome tab group, under the session's first prompt and in the color nearest to its own** ([chrome-panel.md](chrome-panel.md#a-sessions-tabs-in-a-group)). The extension has two permissions more, so a panel that is open asks to have it loaded. By the agent, without the user:
  - After **Load it**, the extension is on, and Chrome has not turned it off for the new permissions.
  - With two real sessions, two links clicked in each: two groups, named as the taskbar buttons, and the links open next to their own session's tabs. After a restart from the notice of newer code, which takes some 25 seconds there, the group is the same one.
- The tests for all four: `npm test`, `chrome-panel-groups.mjs`, `chrome-panel-start.mjs`, `chrome-panel-follow.mjs`, `chrome-panel-links.mjs`, `waiting-bar.mjs`, `send-all.mjs`, `md-column-view.mjs`, `review-column.mjs`, `md-column-terminal-comment.mjs` (#82), `terminal-right-click.mjs`, `freeze-focus.mjs`, `queued-comment-return.mjs`, `chrome-panel-send.mjs`, `chrome-panel-surface.mjs` and `chrome-panel-comments.mjs`.
- The README’s smaller screenshots, linked demo, section order and link examples can move with the changes above. They need no additional Windows checks.

## stable/mac

- The README’s link examples can move with the next validated Mac update. No additional Mac checks are needed for the wording.
