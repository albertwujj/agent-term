# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- The commit that adds this entry: a file that is in use when a window replaces it is tried again, and a window that cannot write what Chrome loads is still there for the panel (#29).

  By the agent, all of it:
  1. `npm test` and `node test/e2e/chrome-panel-none.mjs`. `test/atomic-file.test.js` has two processes replace one file at the same time, which Windows refused before.
  2. Two windows of AgentTerm started at once, where what Chrome loads differs from what an earlier start wrote. Both are in the panel's list, neither log says `could not write` or `unavailable`, and no `.tmp` file is left in the extension's folder.

## stable/mac

No entries.
