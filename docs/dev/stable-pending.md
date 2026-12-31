# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- `chrome-panel-start.mjs` passes as it is, five times in a row, with Windows' own Node, Electron and Chrome (#134): the folders it works in have a longer path now, and it waits for the new shell's prompt before it types there.

## stable/mac

No entries.
