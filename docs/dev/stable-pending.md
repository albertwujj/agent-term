# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- `125ec96`, a file's name below an address that fills its row (#23), in the window and in the Chrome panel.

  By the agent: `npm test` and `node test/e2e/chrome-panel-text.mjs`, which also covers a screen narrower than 1180 pixels now.

- `bdc08e2`, what the Chrome panel says is at its top (#25): the page that was updated, the page of another session, the comments that wait, and the short messages.

  By the agent: `node test/e2e/chrome-panel-refresh.mjs`, `node test/e2e/chrome-panel-surface.mjs` and `node test/e2e/chrome-panel-follow.mjs`.

  With the user, with Claude Code in the panel beside a page:
  1. Have Claude Code print an address that fills a row of the panel, with the name of a file of the project on the row below. A click on the name opens the file in AgentTerm, and one on the address opens the page.
  2. Write a comment on the terminal's text and let it wait. Its bar is under the session's name, nothing is under the prompt, and the text stays where it was.
  3. Have a page updated that has unsent text. Its row is at the top too, and the search bar (`Ctrl+F`) comes below both.

## stable/mac

No entries.
