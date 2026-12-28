# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

By the agent, without the user, in the real app:

- **A session from Chrome's panel starts in the free shell** (#96). A link clicked in a window at its plain shell, after a `cd` to a folder no other window is in, and **claude** pressed in the panel: it starts in that window. With `sleep 600` running there, and with half a line typed at its prompt, it still has a window of its own, and the shell gets nothing.
- **A window that hides leaves the keyboard where it belongs** (#93). Hidden by its ✕, with its terminal in AgentTerm and in Chrome: the window behind it is in front and gets what is typed. Hidden for being idle, with Chrome in front: Chrome stays there.
- **The panel still knows of a session being started when it loads a newer build** (#97), as you brought it about before: it goes on saying "Starting claude…" until the terminal comes.
- The tests for these: `npm test`, `chrome-panel-views.mjs`, `chrome-panel-follow.mjs`, `chrome-panel-update.mjs` and `auto-hide.mjs`.

## stable/mac

No entries.
