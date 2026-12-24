# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- The commit that adds this entry: banners over the terminal are at its top ([AGENTS.md](../../AGENTS.md#design-rules)). The bar of the comments that wait was near the window's bottom, and the band of a launch line covered that line in an empty shell.

  By the agent, all of it:
  1. `npm test`, `node test/e2e/pty-follows-grid.mjs` and `node test/e2e/queued-comment-return.mjs`.
  2. In a window of AgentTerm, where Windows draws its own buttons over the bar at the top: with two comments waiting on output that was live, the comments' bar, the word that output is paused and a message are one below the other, all of them under the window's buttons, and the newest lines are free.
  3. In the picker of a new window, type `codex` and press `Shift+Enter`: the launch line shows whole under its band. The same from **Start** in the Chrome panel, with `Shift` and a click.

## stable/mac

No entries.
