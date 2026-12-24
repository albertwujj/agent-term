# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- The commit that adds this entry: text that is not sent is seen in a page that was open before the extension was loaded, also where the page has icons, and a page that does not answer is not refreshed.

  By the agent, all of it: `npm test`, `node test/e2e/chrome-panel-refresh.mjs` and `node test/e2e/chrome-panel-update.mjs`.

## stable/mac

No entries.
