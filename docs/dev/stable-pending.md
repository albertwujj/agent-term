# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **An address broken over rows opens whole after a change of width.** In the Windows app, where ConPTY passes on what the shell and the CLI print:
  - A message with a long address, sent in Claude Code while Chrome's panel has the terminal, opens whole from each of its rows, there and back in the window. So does one that was broken in the window, once the panel has the terminal.
  - A long command with an address, typed over several rows of a narrow window: the address opens whole from each row, and after the window is made wide. With zsh if it is there, else bash. Editing the command before it is run, back over a row's start and in a window that changes its width, leaves the rows right.
  - In WSL, `npm test`, `wrapped-path-line.mjs`, `chrome-panel-links.mjs` and `width-copies.mjs` pass.

## stable/mac

No entries.
