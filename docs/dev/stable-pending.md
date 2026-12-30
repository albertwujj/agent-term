# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **AgentTerm installs and starts with node-gyp 13.** It compiles node-pty during `npm ci` in WSL, where it needs Node 22.19 or newer. By the steps of [install.md](install.md), in a separate clone: a fresh setup at the newest `main`, and an update to it from `stable/windows`, each until the window opens and its shell answers. In WSL, `npm test` passes after it.

## stable/mac

No entries.
