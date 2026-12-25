# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- With one page on the screen, a link to a section and a match of a search are gone to (#44). By the agent, in the pages view of a window that fits one page:

  1. `npm test`, and `node test/e2e/md-one-page-links.mjs` and `node test/e2e/runbook-kept-comment.mjs` under WSL.
  2. "setup", from "agent-threads is not installed", opens `docs/setup.md` with "Add the local components" on the screen.
  3. A search goes to a match that is on none of the pages shown, also when it is on the next page.

## stable/mac

No entries.
