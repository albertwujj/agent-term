# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **A window whose terminal is in Chrome lists its tabs** ([what it does](chrome-panel.md#its-tabs-in-the-window)). The rest of it passed in #123; what #122 changed is left, in the Windows app with the panel in Chrome:
  - After a press on a tab further down, and after another tab chosen in Chrome itself, a switch to the window by its taskbar button or `Alt+Tab` has the first row selected and marked, and Enter goes to it. The same with a document open beside the list.
  - With Windows' own Node, Electron and Chrome, `chrome-panel-list.mjs`, its folder given as the WSL path, passes as it is in the repo otherwise.

## stable/mac

No entries.
