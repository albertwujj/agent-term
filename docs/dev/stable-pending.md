# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **The taskbar button before a prompt** (#125, #126), in the Windows app, on the real taskbar beside a button with a CLI's mark:
  - After Esc in the picker, the shell's `>_` is lighter and smaller than the mark, and still easy to read.
  - After `claude` is started, the button has the mark and "waiting for prompt" without the name.
- `session-name.mjs` and `cli-exit-picker.mjs` pass in WSL, and the first with Windows' own Node and Electron too: they check the new title, which macOS does not have.

## stable/mac

No entries.
