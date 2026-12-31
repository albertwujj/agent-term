# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **Claude's prompt has a space after the page**, in the Windows app, with the real Claude Code in WSL: a session started from the Chrome panel on a web page, in a folder Claude trusts, five times, some in a window that is open and some in a new one. What is typed without a space of one's own stands apart from the `:`, and there is one space, not two. The space goes in once the CLI sets its title, and what is to be seen is whether the CLI takes keys by then through WSL.
- `chrome-panel-start.mjs` passes, where it can run there.

## stable/mac

No entries.
