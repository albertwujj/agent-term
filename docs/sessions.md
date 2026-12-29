# Sessions

Every session is a whole OS window; there are no tabs.

## Start or resume a session

<p align="center">
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-picker.gif"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-picker.gif" alt="filter your sessions and pick the right one, or start a new session"></a>
<br><strong>Find any past session: type a few letters. Or start a new one.</strong>
</p>

Right-click a taskbar button or Dock tile and choose Start or resume session, or press Ctrl/Cmd+Shift+N with an AgentTerm window in front. A new window opens with the picker: your past sessions, filtered as you type by your prompts, the agents' own titles, and the web page a session was started on. Resume one, start a new one (with options, if you want them), or drop to a plain shell. When a session's CLI exits, its window returns to the picker, ready for the next task in a fresh shell. Press Ctrl/Cmd+Shift+N again with the picker in front to bring back the hidden session you used last.

<a name="start-an-agent"></a>

**Starting an agent.** Type the CLI's command (`claude`, `codex`, or another) and press Return. From then on the AI CLI runs in a real shell, as in any other terminal. AgentTerm starts Codex from its session picker with scrollback; when starting it by typing in the shell, use `codex --no-alt-screen` for the same behavior.

<a name="resume-an-existing-cli-session"></a>

**Picking up a session from before this terminal.** Start the CLI as a new session and resume the existing one inside it; the first prompt after the resume becomes the terminal session's initial prompt.

## Switch to the right running session

[![A button or tile per session: pick the one you meant. Enlarged Mac Dock tiles and Windows taskbar buttons; background session content is blurred.](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-switching.gif)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-switching.gif)

On Windows each is its own taskbar button, labeled from the session's initial prompt in a color locked to the session, with a working indicator and a live preview of what it is doing. On a Mac each is its own Dock tile, in the session's color with the first letters of its initial prompt, and a bar beneath it while the agent works. Point at one to read more of each session's prompt. Run each session full screen and a Mission Control swipe shows every session at once, its initial prompt pinned at the top.

**A tile or a taskbar button is an effective visual signature for your session.** A tile like "[I'd](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/dock-tile.png)" looks thin at first, but its color and the first letters of your own prompt become familiar quickly. A link or a log you paste first is left out of the name, and the picker still finds the session by it.

To keep the taskbar and Dock uncluttered, AgentTerm automatically hides sessions you have stopped using, based on your activity, and closing a window hides its session while the CLI runs; the picker brings them back, and brings forward a session whose window is already open.

On Windows, a WSL bug can leave a session's `wsl.exe` spinning a CPU core until its shell exits. AgentTerm watches for it, and once that session's Claude is idle with nothing unsent, it restarts the shell in the same window and resumes the Claude session.

## Find and resume sessions

[![Find any past session: type a few letters. The same picker frame shown in the README demo.](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/hero-session-resume-7203e443ab10.webp)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/hero-session-resume-7203e443ab10.webp)

See the [full picker demo](#start-or-resume-a-session).

## Bootstrap

**Type `npm run start` once, from the directory you want the terminal to open in.** Three ways a window comes to be, and where each starts:

| Window | How it opens | Starts in |
|---|---|---|
| The first | `npm run start` (from any directory, with `--prefix` pointing to the agent-term source) | the directory you ran npm in |
| Another | right-click a taskbar button or Dock tile, or `Ctrl/Cmd+Shift+N` with an AgentTerm window in front | the directory the current session's agent was started in; before a first prompt, the window's own start directory |
| After the last closes | spawned automatically | the same rule, from the window that closed |

- Every new window picks up the latest source from your agent-term clone; a build that fails stops that launch rather than running stale bundles.
- If the picker's directory is not the one you want, `cd` there, then start the CLI.
- To close the last window without getting a fresh one, type `exit`. Like `cd` and the CLI's name, it is just a shell command.

You can set up the first AgentTerm window to open at sign-in after a reboot. Your coding agent can help with a PowerShell logon task that launches via WSL on Windows, or a per-user LaunchAgent on macOS.
