# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- Comments on the web page beside the panel ([chrome-panel.md](chrome-panel.md#comments-on-the-page)), on a real Gerrit draft. The rest of it was checked at a786dea. With the user, on the Gerrit they are signed in to, in a change they pick and with their word before a draft is saved:

  The agent saves a draft of a few lines, and the user loads the page. They select part of the draft and ask for a change to it, in the box on the page. The CLI in the panel changes the draft, prints `Page updated:`, and the page shows the new draft. The letters typed in the box do nothing in Gerrit. The draft is deleted after, never published.

  The report is public: nothing of that Gerrit goes into it but its version and what worked.

## stable/mac

No entries.
