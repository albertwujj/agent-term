# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- `chrome-panel-start.mjs` passes as it is, five times in a row, with Windows' own Node, Electron and Chrome (#134): it presses Escape once the picker has the keyboard now, waits for a prompt that is no half-drawn `echo $$`, and reads what a CLI was started with once that is whole.

## stable/mac

No entries.
