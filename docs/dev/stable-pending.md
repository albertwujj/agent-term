# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **A switch to a window whose terminal is in Chrome** ([what it does](chrome-panel.md#switched-to-its-window)), in the Windows app with the panel in Chrome:
  - With one tab, Chrome comes to the front on it, and does not only flash its taskbar button: from the taskbar button, `Alt+Tab` and `Win` with a number.
  - With several, the window stays and lists them, Enter goes to the first, and a press on another goes there.
  - `Ctrl+Shift+U` in the panel reaches it, and is not taken by Chrome. The window comes forward with the list and stays, Esc goes back to Chrome, and a file that is picked opens with the terminal beside it.
  - With the window's close button and **Cancel** in the dialog, the window stays.
  - In WSL, `npm test` passes, and with Windows' own Node, Electron and Chrome, `chrome-panel-switch.mjs`.

## stable/mac

- **A switch to a window whose terminal is in Chrome** ([what it does](chrome-panel.md#switched-to-its-window)), with the user's own Chrome: from the Dock and with `Cmd+Tab`, whether half a second is right, and `Cmd+Shift+U` in the panel.
