# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

By the agent, without the user:

- **The bundles are replaced only once all are compiled** (#104). Following [install.md](install.md) in a clone and with a data folder of their own, a fresh setup and an update from `stable/windows` each open their window. In WSL, `npm test`, and `pty-follows-grid.mjs` with `scripts/build-runtime.js` run over and over beside it, as in your report.
- **A press on the bar that leaves a page gives the terminal the keyboard.** It went nowhere when the page had it: a review or a web page, clicked in, and then left by a press on the bar under the three columns, or on the bar of the page at full width. In the real app, with a real press, what is typed next is in the terminal. In WSL, `review-column.mjs`, which now presses as long as a hand does.
- The Chrome guide's instructions for opening the panel can go with the changes above. `npm run test:docs` passed.

## stable/mac

No entries.
