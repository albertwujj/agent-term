# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **One press restarts a session on the new code**, and waits for what it would cut short ([auto-hide.md](auto-hide.md#when-agentterms-code-changes)). By the agent: `restart-on-current-code.mjs`, and on Windows itself by hand, in a window that says the code changed, with the real CLIs in WSL. Codex or Claude Code idle: a click into the terminal and then one press restarts. At work: the notice says that it waits, and the session restarts by itself after the turn, with Codex too (#72). With another app in front by then, whether the session was at work or idle when pressed, the new window opens behind that app and what is typed goes on into it (#71); with the user still at the old window, the new one has the keyboard. Say how a window that opened behind looks: it has the screen's size without being maximized. At Codex's `/model` list, a press waits until the list is closed. With the prompt empty in Codex, **To prompt** puts a comment on the prompt's first row, not under an empty one.

## stable/mac

No entries.
