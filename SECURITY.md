# Security

## What AgentTerm touches

AgentTerm needs no account, sends no telemetry, and runs no server. These features can make network connections:

- A web link you open goes to your browser or opens in the window. Pages opened in the window can load their own resources.
- An IDE jump connects to the optional navigator plugin on `127.0.0.1`.
- The optional [Chrome panel](docs/chrome-panel.md) connects to a window through a local socket, not over the network, with a key kept in AgentTerm's app data.
- Once you set `hubUrl` in `~/.agent-term/config.json` for the optional phone view, AgentTerm sends your first prompt, machine name, and live terminal screen to your hub, and accepts input back. The address must be `https`, so that traffic is encrypted; AgentTerm refuses plain `http` except to `localhost`.

Your shell and coding agents can make their own network requests, as they do in any terminal.

**Project files.** AgentTerm sees what you type and what programs print. It reads files you open and saves edits you make in its viewers. Pasting an image writes a copy to your system's temporary folder.

**App data.** It saves prompts, agent titles, and working directories for the session picker, plus diagnostic logs, in `~/Library/Application Support/agent-term` on macOS or `%APPDATA%\agent-term` on Windows. Logs older than a week are removed at startup. Pages opened in the window can also leave cookies and cache there.

**Chrome.** If you have Chrome, AgentTerm registers a small helper with it at startup, which Chrome starts only for AgentTerm's own extension. You add that extension yourself; it can see the addresses of your open tabs, and what you type in its panel goes to your shell. It puts the tabs of a session in a Chrome tab group named by the session's first prompt; Chrome keeps such groups, and takes them to your other devices if it syncs your tabs. AgentTerm keeps the addresses of the pages you use beside a session in its app data, to show that session with them again. Adding the extension also gives it access to read and change every site you visit, without a question from Chrome. A small script of it runs in each page and notes which boxes you type in, to see whether you have unsent text there before a page your agent changed is loaded again. Nothing of the text leaves the page. In the tabs you use with a session, another script offers to comment on text you select there, while its terminal is in the panel, and tells AgentTerm that you are using the page, so that the session is not hidden as idle. Only when you take that up is anything read for your agent: the selected text, the rest of the line it is on, and the page's title and address. The site's text is marked as such in what the agent gets, and none of it is sent to a shell at its prompt. A third looks at the background colors of the page you are on, to give the panel the page's light or dark look, and tells the panel which of the two it is. You can take that access away in Chrome, under the extension's details. `"chromePanel": false` in `~/.agent-term/config.json` stops all of this.

**Install.** Setup clones this repository and runs `npm ci`, which installs dependencies from the committed lockfile and downloads Electron's binary. On Windows, the launcher installs Windows dependencies in a separate cache when needed and runs each window from a source snapshot in `%LOCALAPPDATA%\AgentTermWslDev`.

**Updates.** AgentTerm does not update itself. New windows run the source in your checkout, which changes when you pull or edit it.

If you want to inspect the source first, ask your agent to clone the repo and review its install scripts and network, file, and shell access before running `npm ci`.

## Reporting a vulnerability

Report vulnerabilities through [GitHub's private form](https://github.com/albertwujj/agent-term/security/advisories/new); keep details out of public issues. Fixes land on `main`, and reach your clone when your platform's `stable/` pointer moves to them; new windows pick them up after you pull.
