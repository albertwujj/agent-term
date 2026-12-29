# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

By the user:

- **Whether these sections are right**, and the rule for them in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

By the agent, without the user:

- **`test/remove-sessions.js` takes your sessions out of the user's picker** (#108), run in WSL with `--data` and Windows' own data folder, while windows are open. Try it on the sessions your last checks left there.

## stable/mac

No entries.
