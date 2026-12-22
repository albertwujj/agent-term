# The terminal in Chrome's side panel (prototype)

An AgentTerm window's terminal can move into a side panel of Chrome, beside a page in your own profile with its logins, and back. The shell and the session stay in the AgentTerm window, which has to stay open; the panel is its screen and keyboard meanwhile.

It is off by default. This is the first step: the terminal alone, with its scrollback, copy and paste. Links, search and comments are still the window's, and opening a page from the terminal is not built yet.

## Turn it on

1. Add `"chromePanel": true` to `~/.agent-term/config.json` (on Windows, the one in the WSL home), or start with `AGENT_TERM_CHROME_PANEL=1`, which reaches the app on macOS.
2. Start AgentTerm. It writes the extension to a folder and registers its helper with Chrome.
3. In `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick that folder:
   - macOS: `~/Library/Application Support/agent-term/chrome-panel/extension` (`Cmd+Shift+G` in the file picker takes a path)
   - Windows: `%APPDATA%\agent-term\chrome-panel\extension`
4. Press the AgentTerm button in Chrome's toolbar, or `Ctrl/Cmd+Shift+Y`.

This is once for each Chrome profile. AgentTerm writes that folder again at each start, so a relaunch brings the extension along with the app: a panel takes the new code the next time it opens, or, if it is open, the next time it looks for a window. A change to the manifest or the background script needs the extension loaded again, which closes the panel; the panel says so and has the button for it.

## How it works

`src/panel/` is AgentTerm's side and `src/chrome-panel/` the extension. Chrome starts a helper (`host.js`, native messaging) for each open panel, which connects to a window's local socket (`server.js`). The window's own terminal goes on reading all the output, on the panel's grid, and the panel is a copy of it fed the same output (`page.js`). When the panel closes or Chrome quits, the helper ends, and the window has its terminal back.

The panel changes the grid's width and never its height. Claude Code answers a change of width by printing its last screen again, which leaves the old copy in the scrollback; `repaint.js` finds that copy by its text and removes it. Measured on 2026-12-21 with Claude Code 2.1.354 (Haiku), between 165 and 45 columns: about 45 repeated lines for each round trip without it, none in ten round trips with it, five of them while it was answering.

The helper is registered for this extension's ID alone, and a window's socket takes a token from a file only the user can read, since whoever connects can type into the shell.

`test/e2e/chrome-panel.mjs` runs the app, the helper and the extension with the installed Chrome, on a profile of its own. Windows is written for and not yet tried.
