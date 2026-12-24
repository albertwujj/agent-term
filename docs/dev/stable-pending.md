# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- `78a0ac1`, a page beside the Chrome panel refreshed when the agent says it changed it ([chrome-panel.md](chrome-panel.md#pages-the-agent-changed)). All else passed.

  With the user: add the sentence from [the user's page](../chrome-panel.md#see-what-your-agent-posted) to the user's guide for Gerrit comments, and have a draft comment posted with that guide while its change is open beside the panel. The draft shows in the page without a press.

- `b233ba1`, paths in the Chrome panel ([chrome-panel.md](chrome-panel.md#what-else-the-text-is)). All else passed, or is in the next entry.

  With the user, if they have an IDE on that machine that AgentTerm can reach: with it open, have Claude Code name a line of a source file, as `path:line`, and click that in the panel. The IDE opens it, and the AgentTerm window stays where it is.

- `281e1a6`, a document opened from the panel on a small screen (#21), and the tab in front of a panel opened after a link that another browser got ([chrome-panel.md](chrome-panel.md#links)). Both showed only on Windows, on a screen and with a default browser the Mac does not have.

  By the agent: `npm test`, `node test/e2e/chrome-panel-text.mjs` and `node test/e2e/chrome-panel-follow.mjs`. Then on that screen, with the terminal in the panel:
  1. With the panel at 44 columns, open a Markdown file from it. The terminal is beside the document with all of its text, and without its scrollbar.
  2. At 54 columns the ends of the rows are cut off there. Type a prompt in the window that reaches them: the text moves so that the cursor stays in sight, and back once it is on the next row.
  3. With Edge as the default browser and every panel closed, click a link in one of two sessions, and open the panel in Chrome beside a page of neither. It has the session of the link. Go to a page of the other session and back: the other one stays.

## stable/mac

No entries.
