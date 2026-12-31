# Install AgentTerm from source

AgentTerm runs from a source checkout; it has no installer or package. A checkout follows `stable/mac` on macOS or `stable/windows` on Windows, the newest commit from `main` that has been used or fully tested on that platform, and agent-threads follows the same one because the two change together. Development happens on `main`; [moving a pointer](development.md#move-a-stable-pointer) is its own step. The Electron UI must run on the host operating system. On Windows, the shell and the coding agents still run inside WSL.

The former Windows installer pipeline is frozen and no longer tested. Its last-known design and build procedure are preserved only as historical reference in [maintainer/windows-installer.md](maintainer/windows-installer.md).

## Platform differences

| | macOS | Windows |
|---|---|---|
| Electron UI | Native macOS process | Native Windows process launched from WSL |
| Terminal shell | Your native shell | The invoking WSL distro |
| Checkout | `~/agent-term` | `~/agent-term` inside the WSL distro |
| Dependencies | One macOS `node_modules` | Linux `node_modules` for builds/tests, plus an isolated Windows cache for the UI |
| Phone view config | `~/.agent-term/config.json` | `~/.agent-term/config.json` inside the WSL distro |
| UI end-to-end tests | Native desktop | Linux Electron, no window |

Windows gets taskbar buttons and live DWM previews for active sessions; before any CLI the button carries the picker's list, three session-colored rows, or a shell's prompt, then the CLI's mark, underlined in the session's color from a first prompt that is only a paste. Its text before any CLI is the name of the shell's folder ([src/folder-name.js](../../src/folder-name.js)). macOS gets a Dock tile per session: the session color with the leading letters of the user's first words, or with the CLI's mark until there are some, the mark on gray before the first prompt, and before any CLI the picker's list or a shell's prompt. While the pointer is on a tile, it has the prompt's first words in place of its letters, or before any CLI the folder's name ([src/dock-hover.js](../../src/dock-hover.js)). AgentTerm asks the Dock which tile the pointer is on, which macOS allows once the terminal app it was started from is on in System Settings > Privacy & Security > Accessibility; until then the pointer turns every session's tile, anywhere on the Dock, and AgentTerm does not ask for the permission. The Dock label and Cmd-Tab name a process after the bundle folder it was launched through, so `npm run start` launches through an AgentTerm.app link that the build places next to the unpackaged Electron.app; the build also writes the name into the bundle's Info.plist, which titles the application menu. Each session there works best in its own full-screen space, where Mission Control shows the initial prompt pinned at the top of each window.

## macOS

Install the current Node.js LTS release, then:

```bash
git clone -b stable/mac https://github.com/albertwujj/agent-term ~/agent-term
cd ~/agent-term && npm ci
```

Then launch from the directory you want the terminal to open in, which is your project rather than the clone:

```bash
npm --prefix ~/agent-term run start
```

That is the only command needed to launch from source, and the directory npm runs in is the one the window opens on. `Cmd+Shift+N` opens another AgentTerm window in the established agent session's directory; before the first prompt is captured it keeps the original launch directory. Closing the last window starts a fresh one under the same rule. Type `exit` in the shell to end the session without one.

## Windows with WSL

### Prerequisites

You need Node.js in two places for two different jobs:

- **WSL Node.js** runs the start command, builds and tests. Install the current LTS release inside your distro using your preferred Linux Node version manager or package source.
- **Windows Node.js** installs and hosts the native Windows Electron process. It never installs dependencies into the WSL checkout.

If WSL itself is not installed, open Windows PowerShell and run `wsl --install` first. Then install Windows Node.js from the same PowerShell—not from a WSL prompt:

```powershell
winget install --id OpenJS.NodeJS.LTS --source winget
node.exe --version
npm.cmd --version
```

If WinGet is unavailable, use the LTS installer from [nodejs.org](https://nodejs.org/en/download).

### Get the source and start

Clone into WSL's native filesystem and run every project command from WSL:

```bash
git clone -b stable/windows https://github.com/albertwujj/agent-term ~/agent-term
```

The window needs nothing more: the start command installs its Windows dependencies. To build, run tests, or use `npm run start:linux`, also run `npm ci` in the clone for the Linux dependency tree.

Then launch from the directory you want the terminal to open in:

```bash
npm --prefix ~/agent-term run start
```

From WSL, `npm run start` invokes Windows PowerShell for the host-side seam. On its first run it creates an isolated Windows dependency cache under `%LOCALAPPDATA%\AgentTermWslDev`, with a generation for each install-affecting dependency state, takes a per-process snapshot of the current source, and launches Windows Electron from that snapshot. Separate generations let an updated launch coexist with older AgentTerm processes whose Electron files remain locked by Windows; once no AgentTerm process runs from an older generation, the next window's start deletes it in the background. It neither reads nor modifies WSL's Linux `node_modules`. The terminal opens in the original checkout, and all later WSL probes stay pinned to the distro that launched it. The taskbar button's right-click menu then offers "Start or resume session", the same as Ctrl+Shift+N: a Jump List task starts with no environment, so the running app keeps the launcher's environment in `launch-env.json` in that cache and the task hands it to the bootstrap by argument.

`npm run start:linux` starts Linux Electron through WSLg instead, for trying the UI on the same build the end-to-end tests run. That window sees Linux rather than Windows and has no Windows taskbar integration.

## Update an existing checkout

Stop AgentTerm, then, from your project, pull the checkout and its agent-threads clone and reinstall:

```bash
git -C ~/agent-term pull --ff-only
git -C ai/agent-threads pull --ff-only
npm --prefix ~/agent-term ci
```

Each pull follows the `stable/` pointer the clone was made at.

Start it again with `npm run start`. Running `npm ci` on every update keeps native dependencies and generated tooling aligned with the checked-in lockfile. From WSL it updates only the Linux tree for builds and tests; the start command keeps the window's Windows dependencies aligned on its own.

## Windows troubleshooting

- **“Windows Node.js/npm is required”**: run `node.exe --version` and `npm.cmd --version` in Windows PowerShell. Reinstall the LTS package if either command is missing.
- **“powershell.exe was not found from WSL”**: Windows interoperability is disabled or unavailable in that distro. Re-enable WSL interoperability before launching AgentTerm.
- **The phone view's indicator says streaming is disabled**: `hubUrl` goes in `~/.agent-term/config.json` inside the WSL distro.
- **The wrong distro opens**: always run `npm run start` from the distro you want AgentTerm to use. The launcher carries that distro name into the Windows process.
