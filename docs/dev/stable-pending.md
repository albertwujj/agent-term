# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- `page-line.mjs` passes, in several runs beside another test, and `cli-exit-picker.mjs` once: the title ConPTY sets, or one a shell has for the command it runs, no longer counts as a CLI's, so a CLI that quits at once leaves a shell (#151). The bash in the first now sets the early title of #150 as well.
- The real Claude Code in WSL, started from the picker: it is a session as before, with the first prompt for its name.
- The real Codex in WSL, started from a Chrome tab: the prompt has the line `Web page <url> "<title>":` once and whole, not sent, with the cursor on the row under it. What is typed there goes with it in one prompt, and names the window alone. Claude Code passed; Codex could not reach its service from that machine. The pointer does not wait for this one, by the user's decision.

## stable/mac

No entries.
