# Agent Term

Electron terminal for coding agents, on macOS and Windows (on Windows the shell and the agents run in WSL). It runs from a source checkout; there is no release, installer or package. Development happens on `main`; users clone `stable/mac` or `stable/windows`, which point at `main` commits that were used, or validated in full, on that platform ([docs/dev/development.md](docs/dev/development.md#move-a-stable-pointer)).

## Read first

- [docs/dev/install.md](docs/dev/install.md): getting it running from source on each platform, and the start commands.
- [docs/dev/development.md](docs/dev/development.md): the edit loop, logs, and the build and test commands.
- [docs/dev/mac-windows-collab.md](docs/dev/mac-windows-collab.md): how an agent on the Mac and one on Windows take turns. Read it when the user names it, and when you push an entry under `stable/windows` from the Mac: you then watch for the report without being asked.
- [docs/setup.md](docs/setup.md) and the rest of [docs/](docs/): what users read.

## Rules for this repo

- When Codex contributes to a commit, include `Co-authored-by: Codex <noreply@openai.com>` in its commit message.
- User docs under `docs/` say what a reader is glad to know before using the app, in plain sentences, and leave out what using it shows them: the UI's own words (labels, hints, key lists, messages) and what a reader already expects. A key the UI never surfaces is the one exception, named once. Read [docs/dev/user-docs.md](docs/dev/user-docs.md) before writing or editing one.
- Tests and checks leave the user's screen, keyboard and clipboard alone, on macOS and Windows alike: launch AgentTerm through `test/e2e/electron.mjs`, in a scratch script too. Using the real ones is the exception, for what cannot be checked without them ([docs/dev/development.md](docs/dev/development.md#tests-leave-the-user-alone)).
- Do not create GitHub releases or tags, and do not bump the version in `package.json`; it is kept as historical build metadata.
- `stable/mac` and `stable/windows`, here and in agent-threads, move only forward to commits on `main`, through `npm run promote`: when the user asks, or when the commits are validated as [docs/dev/development.md](docs/dev/development.md#when-an-agent-moves-a-pointer) sets out. After each push to `main`, the agent that pushed moves them or records what they wait for, in the same turn. Never commit to them.
- The Windows installer pipeline (`npm run dist:win`) is frozen and untested; [docs/dev/maintainer/windows-installer.md](docs/dev/maintainer/windows-installer.md) is its record.
- JetBrains plugin builds and releases belong to [albertwujj/intellij-navigator](https://github.com/albertwujj/intellij-navigator).
- `src/stream/` is the client for [agent-stream-hub](https://github.com/albertwujj/agent-stream-hub), the phone viewer. The protocol (`stream.md`) and the hub setup (its README) live in that repo, which the comments reference as a sibling checkout; the terminal's side is `hubUrl` in `~/.agent-term/config.json`; the hub secret is entered on the phone.

## Design rules

- Nothing supports older AgentTerm or older agent-threads. Code, tests, the agent-threads guide and the user docs are written as if every host, kit and checkout is current: no fallback branches, and no notes about older clones or transition states. A note about an older setup goes in `docs/dev/`, and only when it is needed and not obvious. A difference between the review and markdown surfaces is not an older case, and is still stated.
- The docs name the addresses of repositories, and the source names none, so a copy hosted elsewhere has only its docs to change, tests included: what a test asks of the docs is in `test/docs.test.js` alone and holds for any copy's, and an end-to-end test that opens one of these pages reads its words off the page. A help link opens the page of the clone AgentTerm runs from (`src/help-pages.js`), and a prompt that needs an address sends the agent to that page for it.
- When what an agent does and what AgentTerm shows fall out of step, AgentTerm closes the gap from what it can observe: the journal, the terminal, the store. The agent-threads guide gets no ordering rule for the agent, and no sentence granting the freedom either; facts only the agent knows still belong there. Derive such state from current facts rather than toggling it on events.
- Typed but unsent work survives whatever would drop it, such as a change of view, a reload or a close: it is kept as a draft in its surface's store (`src/thread-drafts.js`), not guarded by a block or a warning. Block or warn only where keeping it cannot work.
- Size the UI in terminal cells and shares of the screen, not in pixel counts tuned to one display. Users run larger text sizes, so even a large monitor can be small in logical points; give small screens a defined layout (1280×720, a laptop at a larger text size, Windows at 125–150% scaling) and test a layout at a range of sizes.
- A banner, bar or message over the terminal goes at the top and covers rows there, without moving the text: what is newest is at the bottom. Only while the shell may still be empty, with its prompt in those rows, does a band keep its height clear instead (`src/band-rows.js`).
- Claude Code is supported in its default inline renderer, not its fullscreen one ([docs/dev/cli-rendering.md](docs/dev/cli-rendering.md)). Justify a fix against the inline renderer; an issue that shows only in fullscreen is out of scope.
