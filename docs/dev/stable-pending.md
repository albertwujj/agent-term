# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **Chrome's panel shows only the session its tab belongs to, and a short list in any other tab** ([chrome-panel.md](chrome-panel.md#the-session-of-the-page-in-front)). It has no picker of its own any more. By the agent, without the user:
  - With two real sessions in windows in sight, in different folders, a tab of neither lists both, and the folder is a menu that names them from `~` (the home folder is asked of WSL). With the other folder chosen, `claude` starts there, in a window of its own that opens behind Chrome.
  - A real Claude Code left with Ctrl+C twice in the panel: the list has **Resume** for it first, and Enter resumes it there.
  - The menu opens over the panel, readable beside a light page and beside a dark one. A test cannot show it, as Chrome draws it.
- **A window that closes asks about its Chrome tabs, and one hidden for being idle closes them** ([chrome-panel.md](chrome-panel.md#a-window-and-its-tabs)). By the agent, without the user:
  - The window of a session with a tab in Chrome closed by its ✕: the question is one Windows dialog with four buttons. Enter closes the tabs and Esc closes nothing. **Go to tab** brings Chrome to the front, on that tab.
  - A tab that was kept offers **Reopen**, and the window that comes back stays behind Chrome.
- **A document opened from the panel brings the terminal back in one change of width.** In a window about 1600 by 900, a click on a `.md` path in the panel: Claude Code prints its last screen once, beside the document.
- The tests for these: `npm test`, `chrome-panel-tab.mjs`, `chrome-panel-follow.mjs`, `chrome-panel-links.mjs`, `chrome-panel-groups.mjs`, `chrome-panel-one.mjs`, `chrome-panel-text.mjs`, `chrome-panel-page-comments.mjs`, `chrome-panel-refresh.mjs`, `send-all.mjs`, `auto-hide.mjs`, `cli-exit-picker.mjs` and `waiting-bar.mjs`. `chrome-panel-start.mjs`, `-pick.mjs` and `-picker.mjs` cannot run in the Windows start through WSL, so the steps above stand in for them.

## stable/mac

No entries.
