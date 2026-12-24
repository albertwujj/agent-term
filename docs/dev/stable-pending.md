# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

The agents there cannot push: they report in GitHub issues, as [development.md](development.md#record-what-a-pointer-waits-for) sets out.

- `78a0ac1`, a page beside the Chrome panel refreshed when the agent says it changed it ([chrome-panel.md](chrome-panel.md#pages-the-agent-changed)). ConPTY prints the screen again in its own way, which must not count as the agent printing the line again, and Chrome's own question about a site could not be answered in a test.

  By the agent: `npm test`.

  With the user, one step at a time, with Claude Code in the panel beside a Gerrit change. To "print the line" is to ask Claude Code: "Print `Page updated: <address of the change>` on a line of its own, and nothing else."
  1. Start AgentTerm from the test clone and open the panel. It asks to be loaded again: press **Load it** and open it again.
  2. Print the line. A row under the terminal names the page. Press **Refresh**: the page loads again.
  3. Print the line and press **Always refresh this site**. Chrome asks about the site; allow it. The page loads again.
  4. Go to another tab and print the line. The change loads again by itself, and the tab in front stays in front.
  5. Write a few words in a reply box of the change and do not send them. Print the line. The page is left alone, and the row says that there is text not sent. Empty the box and print the line: the page loads again.
  6. Give the terminal back and bring it here again, twice, then make the panel wider and narrower. The page does not load again.
  7. Add the sentence from [the user's page](../chrome-panel.md#see-what-your-agent-posted) to the user's guide for Gerrit comments, and have a draft comment posted with that guide. The draft shows in the page without a press.

## stable/mac

No entries.
