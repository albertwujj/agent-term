# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- `page-line.mjs` passes, in several runs beside another test: a title that a shell sets just before it runs the CLI no longer brings the page's line (#150). A failure by #151 does not count, as that is older.
- The real Codex in WSL, started from a Chrome tab: the prompt has the line `Web page <url> "<title>":` once and whole, not sent, with the cursor on the row under it. What is typed there goes with it in one prompt, and names the window alone. Claude Code passed; Codex could not reach its service from that machine.

## stable/mac

No entries.
