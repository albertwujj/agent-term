# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- The real Codex in WSL, started from a Chrome tab: its first prompt is the notice in `src/page-launch.js`, whole, with its `’` and the page's title as they are. It does nothing until it is asked. The window has no name until the user has typed, and then it is their words. Claude Code passed; Codex could not reach its service from that machine.

## stable/mac

No entries.
