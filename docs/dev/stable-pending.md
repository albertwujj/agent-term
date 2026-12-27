# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **`hidden-closes.mjs` ends by itself** and leaves no window behind (#78). By the agent, without the user: run it, which takes about half a minute. The app itself passed at 82ed869, and only this test changed since.

## stable/mac

No entries.
