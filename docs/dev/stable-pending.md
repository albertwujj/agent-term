# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **A web page that no session has starts Claude Code or Codex from the row at the top of Chrome's panel** ([chrome-panel.md](chrome-panel.md#a-session-started-on-the-page)). It was checked at c428a8b, but for two things mended since. By the agent, without the user:
  - With a CLI running in the window shown and several sessions in the log, the row names the folder of the session used last, the first one the picker lists, and `claude` starts there (#84).
  - In a window's shell, `codex` left with Ctrl+C at its question whether to trust the folder leaves the shell: the panel's title is no longer "codex", and after a `cd` the row on another page names the new folder, without **picker** (#85).
- **The tabs of a session are in a Chrome tab group, under the session's first prompt and in the color nearest to its own** ([chrome-panel.md](chrome-panel.md#a-sessions-tabs-in-a-group)). The extension has two permissions more, so a panel that is open asks to have it loaded. By the agent, without the user:
  - After **Load it**, the extension is on, and Chrome has not turned it off for the new permissions.
  - With two real sessions, two links clicked in each: two groups, named as the taskbar buttons, and the links open next to their own session's tabs. After a restart from the notice of newer code, which takes some 25 seconds there, the group is the same one.
- The tests for both: `npm test`, `chrome-panel-groups.mjs`, `chrome-panel-start.mjs`, `chrome-panel-follow.mjs`, `chrome-panel-links.mjs` and `cli-exit-picker.mjs`; and in WSL as they are, unchanged, `send-all.mjs`, `md-column-view.mjs` and `md-column-terminal-comment.mjs` (#86).
- The README’s smaller screenshots, linked demo, section order and link examples can move with the changes above. They need no additional Windows checks.

## stable/mac

No entries.
