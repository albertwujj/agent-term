# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- The real Claude Code and Codex in WSL, each started from a Chrome tab: the first prompt is the notice in `src/page-launch.js`, whole, with its `’` and the page's title as they are, and with no "Pre-filled prompt" under it. Neither does anything until it is asked. The window has no name until the user has typed, and then it is their words.
- A session whose first prompt is only a paste: the taskbar button has the CLI's mark and the CLI's name for its text, its preview card has the paste from the first word on, and the bar in the window has the paste in grey. Words typed next name all three. The picker finds the session by the paste, and by a page opened from it, with what matched in a line under its name.
- `session-name.mjs`, `chrome-panel-start.mjs` and `chrome-panel-groups.mjs` pass. The first has a check of the window's title that macOS leaves out.

## stable/mac

No entries.
