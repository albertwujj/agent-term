# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- `page-line.mjs` and `chrome-panel-start.mjs` pass.
- The real Claude Code and Codex in WSL, each started from a Chrome tab: the prompt has the line `Web page <url> "<title>":` once and whole, not sent, with the cursor on the row under it and no warning. What is typed there goes with it in one prompt, and names the window alone. In a folder that Claude Code has not been used in, the line comes once its question is answered.

## stable/mac

No entries.
