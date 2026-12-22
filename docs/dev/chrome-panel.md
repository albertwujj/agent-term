# The terminal in Chrome's side panel (prototype)

An AgentTerm window's terminal can move into a side panel of Chrome, beside a page in your own profile with its logins, and back. The shell and the session stay in the AgentTerm window, which has to stay open; the panel is its screen and keyboard meanwhile.

It is off by default. It is the terminal with its scrollback, copy and paste, web links, and select and comment. File paths, thread references and search are still the window's. Comments go one at a time: there is no batch as in the window.

## Turn it on

1. Add `"chromePanel": true` to `~/.agent-term/config.json` (on Windows, the one in the WSL home), or start with `AGENT_TERM_CHROME_PANEL=1`, which reaches the app on macOS.
2. Start AgentTerm. It writes the extension to a folder and registers its helper with Chrome.
3. In `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick that folder:
   - macOS: `~/Library/Application Support/agent-term/chrome-panel/extension` (`Cmd+Shift+G` in the file picker takes a path)
   - Windows: `%APPDATA%\agent-term\chrome-panel\extension`
4. Press the AgentTerm button in Chrome's toolbar, or `Ctrl/Cmd+Shift+Y`.

This is once for each Chrome profile. AgentTerm writes that folder again at each start, so a relaunch brings the extension along with the app: a panel takes the new code the next time it opens, or, if it is open, the next time it looks for a window. A change to the manifest or the background script needs the extension loaded again, which closes the panel; the panel says so and has the button for it.

## Links

A web link clicked in the terminal opens beside the panel, in the tab of that Chrome window that already has the page, or in a new one. A review or an issue counts as one page (`src/panel/page-match.js`: Gerrit, GitHub, GitLab), so a link to a file of a change goes to the change's tab, and a link to the change itself shows the tab as it was left.

- **In the panel**, the extension opens it (`src/chrome-panel/surface.js`).
- **In the AgentTerm window**, the panel that had this terminal last opens it, if it is still open, and the terminal goes there. Otherwise the system browser gets the link, as without the feature, and a panel opened within two minutes takes the terminal the link was clicked in.

The extension has the `tabs` permission for this: it reads the addresses of the open tabs, and none of what is in them.

## How it works

`src/panel/` is AgentTerm's side and `src/chrome-panel/` the extension. Chrome starts a helper (`host.js`, native messaging) for each open panel, which connects to a window's local socket (`server.js`). The window's own terminal goes on reading all the output, on the panel's grid, and the panel is a copy of it fed the same output (`page.js`). A click on the session's name at the panel's top (**Give back**, under the pointer) returns the terminal and brings its window forward. When the panel closes or Chrome quits, the helper ends, and the window has its terminal back where it is, without coming forward.

The panel changes the grid's width and never its height. Claude Code answers a change of width by printing its last screen again, which leaves the old copy in the scrollback; `repaint.js` finds that copy by its text and removes it. Measured on 2026-12-21 with Claude Code 2.1.354 (Haiku), between 165 and 45 columns: about 45 repeated lines for each round trip without it, none in ten round trips with it, five of them while it was answering.

The helper is registered for this extension's ID alone, and a window's socket takes a token from a file only the user can read, since whoever connects can type into the shell.

A panel taller than the window shows the rows above the terminal's own drawn from its buffer, as beside a document. `surface.js` takes the pointer over both kinds of row and works on cells of the buffer, so links, a selection and a comment do not depend on which kind a row is. Output waits while a comment is written, and an unsent one is kept in Chrome's session storage, so closing the panel does not lose it.

A serialized terminal has no link addresses, so they go with the copy (`links.js`). On macOS the helper brings Chrome in front of AgentTerm, since an app cannot do that for itself.

`test/e2e/chrome-panel.mjs` and `chrome-panel-links.mjs` run the app, the helper and the extension with the installed Chrome, on a profile of its own. They run without windows, so Chrome coming to the front is not covered, and they open the panel's page as a tab. `chrome-panel-surface.mjs` uses Chrome's real side panel, taller than the terminal. Windows is written for and not yet tried ([below](#what-windows-still-has-to-show)).

## What Windows still has to show

An agent on Windows works through this on the `chrome-panel` branch, commits its fixes there, and takes out each item as it passes. `main` and the `stable/` pointers are not part of it. The end-to-end tests run Linux Electron there, so they say nothing about these.

**Set up**, in a clone of its own, so the everyday one stays as it is:

```bash
git clone -b chrome-panel https://github.com/albertwujj/agent-term ~/agent-term-chrome-panel
npm --prefix ~/agent-term-chrome-panel ci
```

Add `"chromePanel": true` to `~/.agent-term/config.json` in WSL, keeping what is there, then start from a project with `npm --prefix ~/agent-term-chrome-panel run start`.

**The agent checks, before Chrome is involved.** Each needs the one before:

1. The window's `%APPDATA%\agent-term\logs\main-<pid>.log` has `[panel] ready` and no other `[panel]` line that reports a failure.
2. `%APPDATA%\agent-term\chrome-panel` has `extension\`, `host.js`, `host.bat` and `windows\<pid>.json`.
3. The default value of `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.agentterm.panel` is the path of a JSON file, whose `path` is that `host.bat`.
4. The helper answers. Start `host.bat` through `cmd.exe` with pipes for stdin and stdout, as Chrome does, and send `{"type":"list"}` framed as in `src/panel/wire.js`: a `windows` message comes back with this window in it. This is Electron run as Node from a batch file, the part most likely to fail.

**The user's part, one step at a time.** Only the user can load the extension and open the panel in their Chrome. The agent gives one step, says what should happen, and waits to hear what did before the next; when something is off, it reads the log and fixes that first.

Loading the extension, once:

1. Open `chrome://extensions` and turn on **Developer mode**, at the top right.
2. Click **Load unpacked** and pick the extension's folder. The agent gives its full path, with `%APPDATA%` written out, to paste into the picker. "AgentTerm" appears in the list.
3. Open a Gerrit change and press `Ctrl+Shift+Y`, or the AgentTerm button behind the puzzle piece in Chrome's toolbar.

Then these, with Claude Code running in the terminal:

1. The panel opens with the terminal in it. Typing, copy and paste work, at the display scaling the user has.
2. Ten times to the panel and back, some while the agent is answering: no line is lost or repeated.
3. **Give back** brings the AgentTerm window forward. Closing the panel returns the terminal without that, and so does quitting Chrome.
4. A link clicked in the panel opens beside it, and a second click goes to the same tab. With Gerrit, so does a link to a file of that change.
5. A link clicked in the AgentTerm window, with the panel open, moves the terminal over. Chrome coming to the front is not built for Windows (`bringChromeForward` in `src/panel/host.js`): AgentTerm is in front at the click, so it is the one that can hand that right on.
6. A selection commented on in the panel reaches the agent.
7. After an edit under `src/chrome-panel/`, `Ctrl+Shift+N` with the panel open: the new window replaces the extension's files, though Chrome and the helper are using them.
