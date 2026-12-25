# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- The Chrome panel is light beside a light page and dark beside a dark one, with the comment button and box on the page, and its scrollbar is 10 px wide in place of 14 ([chrome-panel.md](chrome-panel.md#light-or-dark)). By the agent, with a Chrome profile of its own:

  1. `npm test`, and `chrome-panel-theme.mjs` and `chrome-panel-refresh.mjs` from `test/e2e/` where a Chrome is there for them.
  2. In the panel on Windows, with a CLI in the terminal: beside a light page and a dark one, and after going from one tab to the other, the text, a selection, the banners, the session picker and the scrollbar can be read, and the CLI prints nothing again.
  3. A page switched between its own light and dark theme takes the panel with it, and so does Windows' setting on a page that goes by it. A new tab goes by Chrome's setting.
  4. A dark page loaded again, or left for another dark one, does not flash the panel light.

- In a document or a review being edited, the block caret on the space just after a code span is drawn over that space, where only its corners showed. By the agent: `npm test`, and `md-code-caret.mjs` and `review-code-caret.mjs` from `test/e2e/`, which now measure how much of the space the caret covers.

## stable/mac

No entries.
