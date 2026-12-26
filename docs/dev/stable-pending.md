# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- While the Chrome panel has the terminal, every view of the window says so, with **Take back** ([chrome-panel.md](chrome-panel.md#how-it-works)): on the side the terminal has beside or under a page, where it still showed the terminal; below a document over a part of the window, where the words were behind the document; and in the session's bar where a view leaves no room for them. By the agent, with a Chrome profile of its own:

  1. `npm test`, and `chrome-panel-views.mjs`, `chrome-panel-text.mjs`, `chrome-panel-picker.mjs` and `chrome-panel.mjs` from `test/e2e/` where a Chrome is there for them.
  2. On Windows, with a CLI in the terminal: a web link pressed in the three columns, of a document and of a review, leaves the page where it is and covers both sides of the terminal. **Take back** there brings the terminal back at the width it had, and the CLI prints no screen twice.
  3. With a document's pages over the whole window, the words and the button are in the session's bar, clear of the window's own buttons at 100% and 175% scaling, and a press on the button takes the terminal back and does not drag the window.

## stable/mac

No entries.
