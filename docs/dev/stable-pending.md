# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **Chrome's panel shows only a window with an AI CLI running** ([chrome-panel.md](chrome-panel.md#a-session-started-on-the-page)). A window at its picker or in its shell stays in AgentTerm. By the agent, without the user:
  - A window in its shell, after a `cd` to a folder no other window is in: it is not on the list of a tab with no session. A link clicked in it opens the page without its terminal, with that folder chosen, and **claude** pressed there starts in that window.
  - The same with `sleep 600` running in the shell, and with half a line typed at its prompt: the session has a window of its own instead, and the shell gets nothing.
  - A real Claude Code, asked something and left with Ctrl+C twice in the panel some ten seconds later: its AgentTerm window has its terminal back, at the picker, and stays behind Chrome. **Resume** in the panel goes on with the same conversation.
- **The fixes of #92 and #93**, by the agent, without the user:
  - A session started with **claude** in the panel, in a window of its own: its tab is in its group soon after the first prompt, with no change of tab.
  - A window hidden by its ✕ does not keep the keyboard: the window behind it is in front and gets what is typed. The same with a session whose terminal is in Chrome.
- **A window hidden for being idle closes its Chrome tabs**, with no question ([chrome-panel.md](chrome-panel.md#a-window-and-its-tabs)), which was not tried in the real app yet.
- The tests for these: `npm test`, `chrome-panel.mjs`, `chrome-panel-tab.mjs`, `chrome-panel-follow.mjs`, `chrome-panel-links.mjs`, `chrome-panel-groups.mjs`, `chrome-panel-one.mjs`, `chrome-panel-text.mjs`, `chrome-panel-comments.mjs`, `chrome-panel-page-comments.mjs`, `chrome-panel-refresh.mjs`, `chrome-panel-views.mjs`, `chrome-panel-theme.mjs`, `auto-hide.mjs` and `cli-exit-picker.mjs`. `chrome-panel-start.mjs`, `-pick.mjs` and `-picker.mjs` cannot run in the Windows start through WSL, so the steps above stand in for them. Where a window needs only some CLI, they now type `claude` for a script put first on `PATH` (`test/e2e/fake-cli.mjs`), and no longer `node <file>`.

## stable/mac

No entries.
