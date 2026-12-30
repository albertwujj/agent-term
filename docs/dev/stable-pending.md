# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **The taskbar button has a CLI's mark from its start on** (#127), in the Windows app, on the real taskbar, with the real Claude Code in a folder that is new to it:
  - While it asks whether to trust the folder, the button has its mark and "waiting for prompt".
  - After "No, exit", it is a shell's again, with `>_` and the shell's title.
- `session-name.mjs` with Windows' own Node and Electron: the CLI in it asks something before it sets a title now, and the script follows the button's icon there too, as it does the Dock tile.

## stable/mac

No entries.
