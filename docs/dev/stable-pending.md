# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- Comments on the web page beside the panel ([chrome-panel.md](chrome-panel.md#comments-on-the-page)). By the agent, in a Chrome of its own, with an agent CLI running in the panel's terminal:

  1. `npm test`.
  2. A panel that has the extension from before asks for it to be loaded again, and works after that press.
  3. Text selected on a page beside the panel gets a button. A comment written there and sent reaches the CLI, with the selected text marked, the page's title and its address. `Ctrl+Alt+M` opens the box too.
  4. One left by a click elsewhere on the page waits in the panel's bar, together with one on terminal output, and both go in one message. **Give back** brings what waits to the AgentTerm window.
  5. With the panel closed, and in a Chrome window that has none, selecting text shows nothing.
  6. With the CLI exited and the shell at its prompt, sending says that no agent is running, and the shell gets nothing.

  With the user, on the Gerrit they are signed in to, in a change they pick and with their word before a draft is saved:

  7. The agent saves a draft of a few lines, and the user loads the page. They select part of the draft and ask for a change to it, in the box on the page. The CLI in the panel changes the draft, prints `Page updated:`, and the page shows the new draft. The letters typed in the box do nothing in Gerrit. The draft is deleted after, never published.

  The report is public: nothing of that Gerrit goes into it but its version and what worked.

## stable/mac

No entries.
