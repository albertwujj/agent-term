# Sessions

Every session is a whole OS window; there are no tabs.

## Start or resume a session

<p align="center">
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-picker.gif"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-picker.gif" alt="filter your sessions and pick the right one, or start a new session"></a>
<br><strong>Find any past session: type a few letters. Or start a new one.</strong>
</p>

Open the session picker from the right-click menu on a taskbar button or Dock tile. You can also press `Ctrl/Cmd+Shift+N` with an AgentTerm window in front.

The picker opens in a new window. You can resume a session, start a new one with any CLI options you need, or drop to a plain shell. When you exit a session's CLI, the picker reopens in a fresh shell.

With the picker open, press `Ctrl/Cmd+Shift+N` again to bring back the hidden session you used last.

<a name="start-an-agent"></a>

**Starting an agent.** Type the CLI's command (`claude`, `codex`, or another) and press Return. From then on the AI CLI runs in a real shell, as in any other terminal. AgentTerm starts Codex from its session picker with scrollback; when starting it by typing in the shell, use `codex --no-alt-screen` for the same behavior.

<a name="resume-an-existing-cli-session"></a>

**Picking up a session from before this terminal.** Start the CLI as a new session and resume the existing one inside it; the first prompt after the resume becomes the terminal session's initial prompt.

## Switch to the right running session

[![A button or tile per session: pick the one you meant. Enlarged Mac Dock tiles and Windows taskbar buttons; background session content is blurred.](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-switching.gif)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-switching.gif)

Each session has its own taskbar button on Windows or Dock tile on a Mac. Both show the session's color and whether the agent is working.

**It's easy to recognize what you typed**, so AgentTerm uses the beginning of your first prompt as the label. If you paste a link or an error log and then type “Fix the login bug,” the label starts with “[Fix](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/dock-prompt-hover-c804ec75640b.gif)”. If you need a reminder, hover over the label to see more.

A longer version of your first prompt stays visible at the top of each window. On a Mac, run each session full screen and swipe up for Mission Control to see them all at once.

AgentTerm automatically hides idle sessions to keep the taskbar and Dock uncluttered. Closing a window while the CLI is running also hides the session. Choose the session in the picker to bring its window back or move it to the front.

## Find and resume sessions

[![Find any past session: type a few letters. The same picker frame shown in the README demo.](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/hero-session-resume-7203e443ab10.webp)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/hero-session-resume-7203e443ab10.webp)

The picker filters past sessions as you type. You can search by session title or by text you typed or pasted into a prompt. You can also search by the title or URL of a web page you started the session from or opened from it, such as the number of a Gerrit change.

The picker also completes CLI names, so you can type `cl` for Claude Code or `cod` for Codex and press Return to start a new session.

See the [full picker demo](#start-or-resume-a-session).

## Bootstrap

**Type `npm run start` once, from the directory you want the terminal to open in.**

| Window | How the picker opens | Starting directory |
|---|---|---|
| The first | Run `npm run start` with `--prefix` pointing to the agent-term source | the directory you ran npm in |
| Another | Right-click a taskbar button or Dock tile, or press `Ctrl/Cmd+Shift+N` with an AgentTerm window in front | the directory where the current session's agent started, or the window's starting directory before the first prompt |
| After you close the last visible window | A new window opens automatically | the same rule as above, using the window you closed |
| After you exit a session's CLI | A picker appears even if other windows are open. You can resume the same session to pick up a CLI update. | the previous shell's working directory |

- Every new window picks up the latest source from your agent-term clone; a build that fails stops that launch rather than running stale bundles.
- If the picker's directory is not the one you want, `cd` there, then start the CLI.
- In [Chrome’s side panel](chrome-panel.md), you can start Claude Code or Codex on the current tab. Use the suggested directory or choose one from another open AgentTerm window.
- To close the last window without opening another, type `exit` at the shell prompt.

You can set up the first AgentTerm window to open at sign-in after a reboot. Your coding agent can help with a PowerShell logon task that launches via WSL on Windows, or a per-user LaunchAgent on macOS.
