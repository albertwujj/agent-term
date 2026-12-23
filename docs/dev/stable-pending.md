# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

The agents there cannot push: they report in GitHub issues, as [development.md](development.md#record-what-a-pointer-waits-for) sets out.

- `8d01b58`, how a trip to the Chrome panel takes out the old copy of the screen ([chrome-panel.md](chrome-panel.md)): it left rows of it (#10) and took out real lines of output that repeats itself (#13). It depends on what ConPTY prints at a change of width, which was only simulated on macOS. The rest of `c52a8af` was checked in #14.

  By the agent: `npm test`.

  With the user, one step at a time, the panel open, ten trips to the panel and back for each:
  1. Claude Code counts from 1001 to 1060, a number on each line. Each number is in the scrollback once.
  2. Claude Code writes 60 numbered sentences of some 25 words, and the first trips are made while it writes. Each is there once.
  3. In a shell with no CLI, `yes OK | head -40`, then `yes "the worker waits for a job from the queue, and there is none so far" | head -40`. There are still 40 lines of each.

## stable/mac

No entries.
