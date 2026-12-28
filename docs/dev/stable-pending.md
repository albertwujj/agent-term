# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **A path that Codex breaks over rows in the line above a change opens as one** ("• Edited path-", then "rest.md (+1 -1)" at the left edge). By the agent, without the user:
  - With real Codex in a window narrow enough to break that line, or beside an open document, and a file in the project's folder changed: both halves are underlined as one, and a click on either half, or on a changed line below, opens the file.
  - The tests: `npm test`, and `wrapped-path-line.mjs`, `diff-row-click.mjs` and `link-routing.mjs`.

## stable/mac

No entries.
