# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **A window whose terminal is in Chrome lists its tabs** ([what it does](chrome-panel.md#its-tabs-in-the-window)), in the Windows app with the panel in Chrome:
  - After a switch to the window by its taskbar button or `Alt+Tab`, the first tab is selected, and Enter brings Chrome to the front on it, not only its taskbar button to flash. So does a press on another tab.
  - `Ctrl+Shift+U` in the panel reaches it, and is not taken by Chrome. The window comes forward with the list, on the document open there if there is one, Esc goes back to Chrome, and a file that is picked opens with the terminal beside it.
  - In WSL, `npm test` passes, and with Windows' own Node, Electron and Chrome, `chrome-panel-list.mjs` and `viewer-list-open.mjs`.

## stable/mac

- **A window whose terminal is in Chrome lists its tabs**, with the user's own Chrome: how it looks, Enter after a switch to the window, and `Cmd+Shift+U` in the panel. There the list starts on the document open in the window, and Enter puts the terminal beside it.
