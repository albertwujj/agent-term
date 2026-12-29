# Develop AgentTerm

The app runs from a source checkout, and every window it opens takes the current state of that checkout. [Install](install.md) covers getting the first one running on each platform; this page is the loop after that.

## The edit loop

Edit in the source checkout, then press `Ctrl/Cmd+Shift+N` in AgentTerm. The new window runs your edit. On macOS and Windows, the launcher reuses the runtime snapshot and bundles while the source modification time and dependency state match. To move a session onto an edit, leave its CLI in the old window and resume it from the new window's picker. Once the edit is committed, windows go over to it by themselves, or offer to ([auto-hide.md](auto-hide.md#when-agentterms-code-changes)). A build that fails stops that launch and says so, leaving the window you were working in untouched.

If `package.json` or `package-lock.json` changes, no relaunch is enough: run `npm ci`, then the platform's start command again, so the dependency tree matches the lockfile. From WSL the start command alone updates the window, since it installs a Windows generation for the new lockfile; `npm ci` there updates the Linux tree that builds and tests use. A window running on the checkout's own tree says so itself: a drifted lockfile prints an `[agent-term warn EDEPSTALE]` line into the terminal the window opens, and a package the launch path loads, meaning anything in `dependencies` plus `esbuild`, stops the launch with a window of its own. A missing rebuild or test dependency (`@electron/rebuild`, `jsdom`, `playwright-core`) is not checked at all: the window runs without them, and the tools report their own. Linux Electron performs a preliminary build when started from the shell.

Dependency install-script approvals live in `package.json` under `allowScripts`, pinned to the reviewed versions. When updating a dependency with install scripts, review its setup code and update its approval alongside the lockfile.

## Logs

The main process logs to `logs/main-<pid>.log` under the app's user-data directory (`~/Library/Application Support/agent-term` on macOS, `%APPDATA%\agent-term` on Windows), and so does anything in it that prints through Node's console. None of it goes to the terminal the app was started from: that terminal can close while the window lives on, and a write to it would then fail. What Electron and Chromium print on their own still goes to stdout and stderr. A window started from a shell leaves that output there; a window opened from inside the app (`Ctrl/Cmd+Shift+N`, "Start or resume session" on its taskbar button or Dock tile, or the fresh window that replaces the last one closed) has no console attached, so it lands in `logs/console-<time>-<pid>-<n>.log` beside the main log. Every launch prunes the directory of anything older than a week. Each file is also capped at 4 MB: `main-<pid>.log` rotates to `.old`, while the console file, whose descriptor belongs to the window's stdout and cannot be reopened, is trimmed in place to its most recent output, and the first trim says so in the terminal.

## Builds and tests

Run builds and tests from the source checkout:

```bash
npm run build
npm run test:all
npm run test:e2e
```

`npm run test:docs` runs only the checks of what the app relies on in `docs/`: the pages and sections it opens, and the steps its prompts send an agent to. `npm test` runs them too. A copy of the repository hosted elsewhere has its own docs and nothing else of its own, so once its other files are seen to be the same as here at a tested commit, that is all it has to run.

On Windows these commands use WSL Node.js, and the end-to-end suite launches Linux Electron.

On macOS, run E2E tests in a desktop terminal or an approved unsandboxed agent command. Every E2E script uses `test/e2e/electron.mjs` to check native sandbox permissions before spawning Electron, including when run individually. If Launch Services or WindowServer access is denied, the test fails with `EMACOSSANDBOX` before any UI assertions run; rerun the same command outside that sandbox. Electron's `--no-sandbox` flag controls Chromium's sandbox and cannot remove the inherited macOS restriction, which otherwise causes an AppKit abort before AgentTerm's JavaScript starts. A probe failure reports `EGUIACCESSCHECK` and also stops the launch. The real Dock tile checks in `auto-hide.mjs` read the Dock through System Events; without Accessibility for the terminal they are skipped, with a line saying so.

### Tests leave the user alone

Someone works on the machine while tests run, so by default a test takes nothing of theirs: no window they can see, no keyboard, no clipboard, none of their sessions, no entry in their phone view. `test/e2e/electron.mjs` sees to it, with a fresh data folder for a launch that names none, so every script that opens AgentTerm launches through its `launchElectron`, one outside the repo too:

- **On Linux and in WSL** there is no window at all.
- **On macOS** the windows are transparent, clicks go through them, and the focus, the Dock and the clipboard are the test's own (`test/e2e/unseen.cjs`).
- **With Windows' own Node and Electron**, for what runs only there, it is as on macOS, but for the clipboard, which is the user's: run the tests that copy in WSL.

Using the user's real screen is the exception, for what cannot be checked without it: which window the system puts in front or gives the keyboard, the Dock and the taskbar, the user's own Chrome. Keep to that part, and do such checks together. `AGENT_TERM_E2E_WINDOW=1` has a script open its windows as a user would, which in WSL needs WSLg: run `auto-hide.mjs` and `unhide-older-code.mjs` so on a Mac after a change to how a window hides, comes back or takes the focus.

A check that has to use the user's own data folder leaves its sessions in their session picker. Take them out when the check is done, and only those whose prompts you typed: `node test/remove-sessions.js` lists the sessions, and takes out the ones whose numbers you give it.

## Move a stable pointer

Users run `stable/mac` or `stable/windows`, not `main`. A pointer moves to a commit on `main` once that commit is known good on the pointer's platform: the user has used it there, or the agent that made it has validated it there, or on the other platform for a change that runs the same on both ([below](#when-an-agent-moves-a-pointer)). Move it from the project you work in:

```bash
npm --prefix ~/agent-term run promote
```

It points `stable/mac` (on macOS) or `stable/windows` (in WSL) at the commits checked out in agent-term and in the agent-threads clone your sessions use, found the way the terminal finds it. `-- --threads <path>` names another clone, and `-- --dry-run` only checks. Both commits must already be on `origin/main` and contain the pointer's current commit, or neither repo moves. Moving one platform leaves the other where it is. `-- --pointer stable/windows` (or `stable/mac`) moves the other platform's pointer from this machine, to the commits checked out here; use it once those commits were used or validated on that platform, or run the same there as here. On GitHub, a "stable pointers" ruleset in both repos refuses deleting a pointer or moving it backwards. Nothing is committed to a pointer.

### When an agent moves a pointer

After each push to `main`, the agent that pushed settles its commits before its turn ends: it moves the pointers under the rules below, or records what they wait for ([below](#record-what-a-pointer-waits-for)).

The agent that made a commit moves its platform's pointer to it without asking, and says from which commit to which, when all of these hold:

- The move carries only commits it validated, or whose entries in [stable-pending.md](stable-pending.md) it has carried out; `-- --dry-run` names what a move carries.
- `npm test` and the scripts in `npm run test:e2e` pass on that platform, except a failure the agent has shown is not caused by the change. The agent may skip end-to-end scripts that are clearly unrelated to the change.
- Each change was tried in the real app, and has a test that fails on the code before the change and passes with it.
- A change to how a user sets up or updates AgentTerm, in the steps the docs give or in what those steps run (`npm ci` with its `postinstall`, the dependencies, `npm run start` with the launcher it calls), was tried by following the docs as written in a separate clone, until the window opened: a fresh setup at the new commit, and an update to it from the pointer's current commit. The other tests run in a checkout already installed, so they miss a break there, and such a break leaves the user without the app to fix it from.
- No commit in the move waits for the user: none needs a check the agent cannot make, and none holds a call the user has not made. A change to these rules or to `promote` is always such a call. Once the user has made the check or the call, the commit waits no longer.

The agent moves the other platform's pointer as well, with `-- --pointer`, when every commit in the move runs the same on both platforms and is low in risk, and says why. A commit it is unsure of gets an entry for the other platform.

### Record what a pointer waits for

When an agent leaves a pointer behind its commits, it adds an entry to [stable-pending.md](stable-pending.md), naming the checks still to make. An entry says two things, each on its own:

- **Where the check is made**, by its section: under a pointer, when it has to be made on that platform, or under "Both pointers", when it comes out the same on either. That one is made once, and holds both until then.
- **Who makes it**, within the section: an agent, or the user, for what an agent cannot check or decide. The user asks for the move once they have made theirs.

A move takes out the entries it settled. A commit with no entry waits for the user.

An agent on Windows that cannot push does not commit there. It reports in GitHub issues: one for each failure, with its cause and any fix it tried, and one that lists the checks that passed and the commit they passed at. An agent that can push fixes the failures on `main` and brings the entry up to date: a check that passed comes out, unless a fix since then touches what it covers. Once a report says that every check passed, it moves the pointer to the commit they passed at, with `-- --pointer stable/windows`, and tells the user. How the two agents take turns at this is in [mac-windows-collab.md](mac-windows-collab.md).

## User docs

How to write the pages under `docs/` is in [user-docs.md](user-docs.md).

