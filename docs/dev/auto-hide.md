# Auto-hide for idle windows

This page sets the UX auto-hide delivers; `src/window-cap.js` and `src/input-clock.js` answer to it, and `test/e2e/auto-hide.mjs` checks it in the running app.

Every session is its own window, and a working day leaves several open that you are not using: a fix waiting to be validated, an investigation waiting on a reply. Each is a taskbar button or Dock tile to scan past and a window to type into by mistake. Closing one used to clear the clutter and cost the session. Auto-hide takes a window you have stopped using out of view, and closing a window does the same at once; either way the session keeps running and comes back instantly.

## Goals

1. **Fewer wrong targets.** Only the sessions you are using are on screen, in the taskbar or Dock, and in Cmd/Alt+Tab. A hidden window cannot take focus or keystrokes.
2. **Out of view, still at hand.** A hidden session comes back instantly and exactly as it was: scrollback, viewer band, the draft at the prompt, the agent mid-conversation.
3. **Time away changes nothing.** Leaving the desk, sleep, a locked screen, or an afternoon in other apps hides no window. You return to the windows you left.
4. **Nothing moves on its own.** The taskbar and Dock rearrange only by your hand: when you open or close a window. The window you are using and one whose agent is working stay, and a hidden one stays hidden whatever its agent does.
5. **Closing puts a running session away.** Closing a session's window hides it at once, whatever its agent is doing. A CLI that exits in a window in view ends the session there and then, by whichever route it left (its keys, its own command, a crash), and the window starts over on the picker: the next session begins in it, or the ended one resumes, which is how a CLI picks up an update it installed. Starting over means a fresh shell in the same directory, so nothing the ended session's shell had set carries into the next, and a screen cleared when the next CLI launches. When AgentTerm's code changed since the window started, the picker may open in a new window instead ([below](#when-agentterms-code-changes)). A hidden window has nobody to pick, so its session stays until the window is back; a window whose CLI never started, or exited while hidden, holds a bare shell, and closing it ends the session as typing `exit` does. A CLI suspended with Ctrl+Z has not exited.
6. **Bounded cost.** A hidden session costs what a visible one does, so a fixed number of live sessions holds the total to what that many open windows cost today.

## The clock

Idleness is measured on a clock that advances only with your input in AgentTerm: a minute counts when you typed, clicked, or scrolled in an AgentTerm window during it. Away, asleep, locked, or in other apps, the clock stands still (goal 3).

Agent activity leaves the clock alone. Agents run while you are away, and a clock they advanced would hide everything overnight.

A window's own timer restarts when:

- you focus it or give it input, here or from the phone viewer;
- you use one of its pages in Chrome beside its terminal, or come to a tab of it ([chrome-panel.md](chrome-panel.md#a-window-and-its-tabs)). Use of the panel is input like that in the window;
- its agent finishes a turn while the window is in view. An agent that finishes while you are away leaves its window a full interval once you return.

The phone viewer lists the sessions waiting on you by this timer, most recent first, and the picker lists sessions by it the same way; a session that ended keeps the reading it ended with.

A window is stale after about 60 minutes of this clock without either, and hides at the next opening (below). The number is a starting point, tuned by use.

## When a window hides

Stale windows hide when you open a window: a new one, or a hidden one brought back from the picker. The number of windows only grows at that moment, and the taskbar and Dock are already changing by your hand, with your attention on the new window. Between openings nothing hides, so the set of windows stays the one you know.

These windows stay:

- the focused window;
- a window whose agent is working, through the grace period after it stops;
- a window with a tab in Chrome that has text you have not sent. The others' tabs close with them.

Closing a session's window hides it at once, with none of these exceptions: the close is your hand. A window with nothing to come back as closes: one with no session, such as a picker nobody used, and one whose shell is back at its prompt, running no CLI. Either way, closing the last visible window opens a fresh one on the picker, as closing the last window always has; typing `exit` is the way out without one.

Hidden means gone from every surface a click or keystroke could reach: the screen, the taskbar or Dock, and Cmd/Alt+Tab.

## Coming back

- **From the picker, instantly.** The picker lists a hidden session like any past one, since hiding only puts it away; choosing it brings its window back in front. A session whose window is open comes to the front the same way, since a new window can cover it completely; the picker marks it as active and selects it only when you move to it, because a picker opens to find what has no window yet. The window the picker opened in closes, since it was opened only to find that session, and stays open if that session never answers.
- **From Chrome**, on a page it left open there ([chrome-panel.md](chrome-panel.md#a-window-and-its-tabs)). A hidden session is not in Chrome itself: its terminal is in its window.
- **From the shortcut, pressed twice.** Cmd/Ctrl+Shift+N opens the picker; pressed again with the picker in front, it brings back the hidden session used most recently in the picker's place, as if chosen from the list. With nothing hidden, the picker says so and stays.

These are the only ways back. A hidden window takes no prompts, so any turn it runs was started without you: a job-watch nudge, a scheduled wakeup, a background task ending, or the CLI's own upkeep, such as compacting an idle conversation. Its output cannot tell a result waiting for you from upkeep, so a turn leaves a hidden window where it is, with its timer as it was, and the shortcut still brings back the session you used last.

## When AgentTerm's code changes

A window runs the code it started with, and a session moves to newer code only at the user's press. Between sessions the picker goes there by itself, when all of the change is committed: files on their way to a commit are in any state, so running them is the user's choice. A window the user opens always runs the checkout as it is, uncommitted edits included, which is how an edit is tried.

| | The change is committed | Committed, with more edits that are not | Only edits, not committed |
|---|---|---|---|
| **The CLI exits** | The picker opens in a new window, and the old one closes once that is up. A launch that fails leaves the picker in the old one. | The picker opens in the same window | The picker opens in the same window |
| **A session in use, or brought back from hiding** | The notice, once its agent is idle: when it next finishes a turn, or you come back to its window | The same, and it says that a restart loads the edits too | Nothing |

The notice is where the terminal is, in the window or in Chrome's panel, and comes once for each commit. Its restart opens a window on the new code, which resumes the session, and the old one closes only once that window is up, so a launch that fails costs nothing.

One press restarts, whatever is under way. The notice says beforehand that work under way stops and that a prompt or comments not sent are lost, and nothing is looked for or waited for: what a CLI is doing can only be guessed from its screen and title, and the user sees both. The new window takes the keyboard only if the user is at the old one when it comes up, which on Windows can be half a minute after the press.

A resume opens the conversation by its id alone, without the options the CLI was started with, such as a permission mode, so the CLI's own defaults may apply. The notice names them before the restart, and a session picked in a picker says it as it resumes (`launchOptions` in `src/cli-detect.js`). They are not repeated: that would take a table of every CLI's options, kept up with each release, to tell them from their values and the prompt.

Edits alone are not told: while an agent works on AgentTerm, every open window would say so at each save, with nothing to do about it. A commit counts by what it changes in `src` and the lockfile, so one of the docs alone is no news, and a window that started on an edit before it was committed has it already (`src/new-code.js`).

## Work under way

Closing a session ends what its CLI has going. The live limit can reach one that hid minutes ago, so it asks `underway()` in `src/main.js` first: whether the agent works, by its output and title, and for Claude Code what its own record says too. That record tells an agent in the background (`busy`) and a command left running there while Claude is idle (`shell`), which its title and output do not; the repair of a spinning `wsl.exe` waits on the same statuses. Codex needs none of it: its commands run in its daemon and go on when the window closes. Measured on 2026-12-26 with Claude Code 2.1.358 and Codex 0.180.0. Exiting Claude Code by hand asks about its commands itself.

## Cost

Hidden sessions stay alive, including every one hidden by a close. At most 8 sessions stay alive, hidden and visible together: the most you would want as windows if none were hidden. Past that, the hidden session whose timer restarted longest ago closes: the same timer that hid it, with wall-clock time breaking ties among restarts while you were away. Visible windows are yours, so if you open more than 8 and use them, nothing closes until some hide. A session with work under way stays until that is done, past the limit meanwhile. A closed session resumes through its CLI, as any closed session does.

The limit is a constant. Screen space and attention set it, and neither grows with RAM; a machine that runs 8 windows today already pays for 8 live sessions.

A session that stays hidden and unused for 12 hours of [the clock](#the-clock) closes as well, however few are live, so that the phone viewer lists what is in use. That is three to five days of use, and time away adds nothing (goal 3): a wall-clock limit would end every hidden session over a weekend. The count runs from when the window hid, since one in view can go untouched for longer, and starts over with a prompt from the phone. Using the phone alone does not move the clock. What the agent is doing is not asked: after that long out of sight it hardly matters, and it can only be guessed. The session resumes from the picker and says there why it was closed. The hub lists it as stale, after the others, and drops it a day later.

## To settle by prototype

- **Full-screen sessions on macOS**, which stay for now. A full-screen window has to leave full screen to hide, which may switch you to its Space. If it does, full-screen sessions keep their Space and hide only from the Dock and Cmd+Tab.
- **The two intervals**, to hide and to close.
- **Minimize as hide-now**, for a window you want out of view before the clock gets to it.

## Future considerations

Optional, for if the constant proves wrong in use.

- **A lower limit on small machines.** An 8 GB Mac already runs deep in swap with 5 windows; if hidden sessions bring swap stalls to the visible ones, scale the limit down by RAM.
- **A memory emergency brake.** Close one hidden session per critical-memory signal, with a pause between, so a lagging reading cannot close them all. The readings are indirect: macOS reports free memory near zero on any busy machine and has a pressure level whose warning state is normal on 8 GB, and on Windows the CLI's memory sits in the WSL VM and returns to Windows late. So they can only catch emergencies.
- **Cheaper hidden sessions.** A small host process could own each session's terminal, letting Electron exit while the CLI stays alive. A hidden session would then cost its CLI plus about 15–40 MB instead of about 0.6 GB, and come back with a fresh window on the current checkout and a replayed screen, losing only window-only state such as an open viewer band.
