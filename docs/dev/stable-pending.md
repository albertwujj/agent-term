# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

By the agent, without the user:

- **Tests with Windows' own Electron are unseen** ([development.md](development.md#tests-leave-the-user-alone)). With Windows' own Node, Electron and Chrome, run `chrome-panel-views.mjs` and `chrome-panel-follow.mjs`, once with another window covering the whole screen. Both pass, that window stays the one in front the whole time, and no window or taskbar button of a test is seen. A screenshot such a window takes of itself (`capturePage`) has its content.
- In WSL, `npm test` and the tests that open a window of their own, which now create it hidden and then show it: `md-copy.mjs`, `pty-follows-grid.mjs`, `synchronized-output.mjs`, `terminal-copy.mjs` and `terminal-right-click.mjs`.

## stable/mac

No entries.
