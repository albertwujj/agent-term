# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **An address broken over rows opens whole after a change of width.** In the Windows app, where ConPTY passes on what the shell and the CLI print, a press on each row of the address opens all of it:
  - First, a message with a long address, sent in Claude Code while Chrome's panel has the terminal: there, and back in the window. And one sent in the window, once the panel has the terminal.
  - A long command with an address, run in bash in a narrow window: there, and after the window is made wide.
- **A command that is typed and not run is no worse than before after a change of width** (#116). The steps of the issue at 9a774cb, in the Windows app. If the command is there twice and garbled at that commit too, this holds nothing up.

## stable/mac

No entries.
