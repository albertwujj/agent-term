# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **A taskbar button that asked for attention is right once its window is in front** (#112). In the Windows app, by the steps of the issue: the button has the icon and the title of now a moment after the window comes to the front, and keeps them behind another window.
- **`session-name.mjs`** passes with Windows' own Node and Electron. It has a check of this now, which fails without the change to `src/main.js`.

## stable/mac

No entries.
