# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **One press restarts a session on the new code**, and waits for what it would cut short ([auto-hide.md](auto-hide.md#when-agentterms-code-changes)). By the agent: `restart-on-current-code.mjs`, and on Windows itself by hand, in a window that says the code changed, with the real CLIs in WSL. Codex or Claude Code idle: a click into the terminal and then one press restarts. At work: the notice says that it waits, and the session restarts by itself after the turn, behind the app in front if that is another one. With text typed in the prompt it waits until that is deleted. At a question of the CLI's, such as leave to run a command, it does not restart until that is answered.

## stable/mac

No entries.
