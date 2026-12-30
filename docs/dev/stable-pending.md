# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **An address broken over rows opens whole after a change of width.** `chrome-panel-links.mjs` passes with Windows' own Node, Electron and Chrome, as `chrome-panel-text.mjs` was run there for #110: `AGENT_TERM_CHROME` is the path of `chrome.exe`, without which the script skips. It has a CLI's message with a long address go from the window to Chrome's panel and back, and presses its rows in both. ConPTY prints its screen again on the way, which the fix since f5784da is for.
- `npm test` in WSL, for that fix.

## stable/mac

No entries.
