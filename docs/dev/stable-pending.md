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
  4. Print the line and go to a tab no session knows before the answer ends. The change loads again by itself, and the tab in front stays in front.
  5. Write a few words in a reply box of the change and do not send them. Print the line. The page is left alone, and the row says that there is text not sent. Empty the box and print the line: the page loads again.
  6. Give the terminal back and bring it here again, twice, then make the panel wider and narrower. The page does not load again.
  7. Add the sentence from [the user's page](../chrome-panel.md#see-what-your-agent-posted) to the user's guide for Gerrit comments, and have a draft comment posted with that guide. The draft shows in the page without a press.

- `c4a6494`, the Chrome panel shows the session of the page in front ([chrome-panel.md](chrome-panel.md#the-session-of-the-page-in-front)). The helper now holds a named pipe to several windows at once, and ConPTY must have nothing to print again on the way back to a session.

  By the agent: `npm test`, once for both entries.

  With the user, one step at a time, after the steps above. It takes two AgentTerm windows from the test clone, each with a Claude Code session that has had a prompt, and three tabs in one Chrome window: change A, change B and a page neither session knows, such as mail.
  1. Click the link to change A in the first session, and the one to change B in the second. Each opens in that Chrome window, and its session comes with it.
  2. Go from A to B and back, five times. Each tab brings its session in less than a second, its text is as it was left, and no lines are missing or there twice. Do it once more while one of the two is writing a long answer.
  3. Write half a prompt beside A, go to B and come back: it is still there. Do the same with a comment that is not sent.
  4. Go to the mail tab: the session stays. Go through the tabs quickly: only the one stopped at brings its session.
  5. In A's tab, follow a link in the page to one neither session knows, go to B, and come back: the first session is there. Then press a link in the panel's text: the page opens with the session that is shown.
  6. Point at the session's name at the top and press **Sessions**. Both are listed with their pages. Pick the other one: from then on this page brings that one.
  7. Beside A, press **Give back**: the AgentTerm window comes forward with the text as it was. In Chrome, go to B and back to A: a row offers the first session, and **Switch** brings it.
  8. Open a second Chrome window and its panel, and a third AgentTerm window with a session no panel has had. Click a link there: it opens in the second Chrome window, the one used last, which comes to the front. Close that Chrome window, and click another link: it opens in the first one.
  9. Close the panel: all windows have their terminals again, at their full width, with no lines missing or there twice.

- `cd2bbd7`, a note after a link that could have opened beside the terminal and did not ([chrome-panel.md](chrome-panel.md#links)). The test for someone without Chrome runs on Windows with a `LOCALAPPDATA` of its own, which only a run there shows to be enough.

  By the agent: `npm test`, once for all entries, and `node test/e2e/chrome-panel-none.mjs`.

  With the user, after the steps above:
  1. Close every Chrome panel, open a new AgentTerm window with a session, and click a link in it. The default browser opens it at once, and a note in the AgentTerm window says that the panel is closed and names `Ctrl+Shift+Y`.
  2. Press that in Chrome within two minutes. The terminal comes to the panel. Give it back: the note is gone.

- `b233ba1`, paths, images and search in the Chrome panel, and its own icon ([chrome-panel.md](chrome-panel.md#what-else-the-text-is)). An image pasted there needs a path WSL can read, and the window has to come to the front from a click in Chrome.

  By the agent: `npm test`, once for all entries, and `node test/e2e/chrome-panel-text.mjs`.

  With the user, after the steps above, with Claude Code in the panel:
  1. The extension has a terminal as its icon in Chrome's toolbar, after **Load it** if the panel asks for that.
  2. Have Claude Code name a Markdown file of the project, and click it in the panel. The AgentTerm window comes to the front with the document open and the terminal whole beside it.
  3. Have it name a line of a source file, as `path:line`, and click that. The IDE opens it, and the AgentTerm window stays where it is. A double click on it only picks out the word.
  4. Take a screenshot with `Win+Shift+S` and paste it in the panel with `Ctrl+V`. Claude Code shows `[Image #1]`, and can say what is in it.
  5. Press `Ctrl+F` in the panel and look for a word that is far up. Enter goes from one to the next, and Escape closes the search.

## stable/mac

No entries.
