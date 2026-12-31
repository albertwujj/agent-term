# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **Before a CLI, the taskbar button has the folder's name alone** (#130), in the Windows app, on the real taskbar: with the picker open, in the shell after Esc and after a `cd`, and after a CLI has ended, one that was a session and one that was left at its first question.
- `session-name.mjs` passes in WSL and with Windows' own Node and Electron, and `cli-exit-picker.mjs` in WSL: the first checks a shell's title now, which macOS shows whole.
- **A window on older dependencies leaves the newer ones** (#131): AgentTerm starts from a clone at this commit with `npm run start`, and `windows-dev-bootstrap.test.js` passes with Windows' own Node.

## stable/mac

No entries.
