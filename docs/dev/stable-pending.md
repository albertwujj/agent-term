# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- The terminal is as wide beside a review as beside a document whatever the system's serif, and the marks on links follow its own change of width (#47). The checks of the docs are in one file, and no other test depends on what the docs say (#48). By the agent:

  1. `npm test`.
  2. `column-widths.mjs`, `review-column.mjs` and `md-column-terminal.mjs` from `test/e2e/` pass. Where one fails, the report says at which check: the last two were freed of macOS's numbers here with Georgia as the serif, and not run on Linux.
  3. In the app on Windows, with a CLI in the terminal: from a document in the three columns to a review and back, the terminal keeps its width and the CLI prints nothing again, and back at the terminal alone the underlines are on the links.
  4. In a copy with docs of its own, `npm run test:docs` passes, and so do `runbook-clone-offer.mjs`, `review-dep-install.mjs`, `chrome-panel-text.mjs` and `chrome-panel-none.mjs`, with no file changed but its docs. The report says that they do or which does not, and nothing of the copy.

## stable/mac

No entries.
