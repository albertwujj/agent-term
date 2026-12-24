# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- `5f82664`, a changed page refreshes by itself from the start (#24): the extension has access to every site, and the panel has no refresh to press ([chrome-panel.md](chrome-panel.md#pages-the-agent-changed)).

  By the agent: `node test/e2e/chrome-panel-refresh.mjs`, `node test/e2e/chrome-panel-follow.mjs`, `node test/e2e/chrome-panel-update.mjs`, and `node test/e2e/chrome-panel-surface.mjs`, which takes the line ends of Windows now.

  By the agent too, in a separate Chrome with real mouse and keyboard input, as for the checks at `c1eb6e6`. Only what cannot be done that way is for the user:
  1. Start AgentTerm on this code, press **Load it** in the panel, and open the panel again. Note whether Chrome asked anything. The panel does not say that pages cannot refresh by themselves.
  2. Beside a page of a site that was never allowed one by one, have the agent change the page and print its `Page updated:` line. The page refreshes without a press.
  3. In `chrome://extensions`, under **Details** of AgentTerm, set the site access to **On click**. The panel says at its top that pages cannot refresh by themselves. Press **Allow** there and accept Chrome's own question, which the tests cannot answer: the row goes, and the site access is on all sites again.

## stable/mac

No entries.
