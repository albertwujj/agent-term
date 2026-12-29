# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **A session is named by the user's own words, and is on record before them.** In the Windows app, with a real CLI: paste a log of several lines as the first prompt, then ask something in your own words. The window's title and the picker have the start of the log until then, and your words after, and the picker finds the session by a word of the log too. Then type one prompt of several lines, with the CLI's own key for a new line: the picker's search finds it by its last line, and it is one `prompt` line in `sessions.jsonl`.
- **The taskbar button tells a shell from the picker, and a session without a name from one with it.** At 100% and at a larger display scale, look at the button through the same session: the picker's list, a shell's prompt after Esc, the CLI's mark once it runs, that mark underlined in the session's color after the pasted log, and the button as it was before this change once it has a name. It still shows the agent at work.
- **`session-name.mjs`** passes with Windows' own Node and Electron, and in WSL with `npm test`.

## stable/mac

No entries.
