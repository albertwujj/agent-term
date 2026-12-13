# Agent Term

Electron terminal for coding agents, on macOS and Windows (on Windows the shell and the agents run in WSL). It runs from a source checkout; there is no release, installer or package. Development happens on `main`; users clone `stable/mac` or `stable/windows`, which point at `main` commits the user has used on that platform ([docs/dev/development.md](docs/dev/development.md#move-a-stable-pointer)).

## Read first

- [docs/dev/install.md](docs/dev/install.md): getting it running from source on each platform, and the start commands.
- [docs/dev/development.md](docs/dev/development.md): the edit loop, logs, and the build and test commands.
- [docs/setup.md](docs/setup.md) and the rest of [docs/](docs/): what users read.

## Rules for this repo

- The design rules in @AGENTS.md hold for every change.
- When Codex contributes to a commit, include `Co-authored-by: Codex <noreply@openai.com>` in its commit message.
- User docs under `docs/` say what a reader is glad to know before using the app, in plain sentences, and leave out what using it shows them: the UI's own words (labels, hints, key lists, messages) and what a reader already expects. A key the UI never surfaces is the one exception, named once. Read [docs/dev/user-docs.md](docs/dev/user-docs.md) before writing or editing one.
- Do not create GitHub releases or tags, and do not bump the version in `package.json`; it is kept as historical build metadata.
- `stable/mac` and `stable/windows`, here and in agent-threads, move only forward to commits on `main`, through `npm run promote`, and only when the user asks. Never commit to them.
- The Windows installer pipeline (`npm run dist:win`) is frozen and untested; [docs/dev/maintainer/windows-installer.md](docs/dev/maintainer/windows-installer.md) is its record.
- JetBrains plugin builds and releases belong to [albertwujj/intellij-navigator](https://github.com/albertwujj/intellij-navigator).
- `src/stream/` is the client for [agent-stream-hub](https://github.com/albertwujj/agent-stream-hub), the phone viewer. The protocol (`stream.md`) and the hub setup (its README) live in that repo, which the comments reference as a sibling checkout; the terminal's side is `hubUrl` in `~/.agent-term/config.json`; the hub secret is entered on the phone.
