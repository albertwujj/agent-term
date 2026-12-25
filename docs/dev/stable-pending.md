# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- Help links open the page of the clone in AgentTerm's own viewer, and no prompt or link gives a repository's address (#41). By the agent, in the app started from WSL as [install.md](install.md) says, since the page's path crosses from Windows to WSL:

  1. `npm test`.
  2. With no IDE listening, a click on a line of code shows a notice. Its link opens `docs/ide.md` of the clone in the viewer, with its links and images working, and no browser opens. The same with the terminal in the Chrome panel: the page opens in the AgentTerm window, which comes to the front, and no tab opens.
  3. The notice about the Chrome panel, after a web link went to the default browser, opens `docs/chrome-panel.md` the same way.
  4. In a project without agent-threads, a comment sent on a document offers to clone it. "setup" opens `docs/setup.md` at "Add the local components", and the comment is still there when the document is opened again. "Ask the agent to clone it into ai/" sends a prompt that names the setup page by its path in WSL, and the agent clones from the address on that page.
  5. A review that needs `markdown-it-py` links to `docs/setup.md` at "Install the terminal". Skip it, and say so, if the package cannot be made to look missing there.

## stable/mac

No entries.
