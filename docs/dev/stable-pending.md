# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- "Load it" in the Chrome panel answers the mouse after the window the panel showed crashed, and a start of AgentTerm clears what crashed windows left (#38). By the agent, in a Chrome of its own:

  1. `npm test`.
  2. The case in #38, with the real mouse: one click on "Load it" loads the newer version.
  3. After a window's process is ended by force, the next window to start takes its file out of `chrome-panel/windows`, and leaves those of the windows that run.

## stable/mac

No entries.
