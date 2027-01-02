# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- `cli-exit-picker.mjs` passes, with its check that the CLI's last screen is still there to read: on Windows it scrolls up for it now. The app is as it was.

## stable/mac

No entries.
