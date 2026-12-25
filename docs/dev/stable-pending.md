# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- A kept comment sent with no composer open gets the offer to clone agent-threads (#42). By the agent:

  1. `npm test`.
  2. In a project without agent-threads, write a comment on a document, send it from its card and press "setup" there. Open the document again, scroll away from the comment, and press Send in the bar at the bottom: the page goes to the comment, with "Ask the agent to clone it into ai/", "Send anyway" and "Cancel" under it. The same with Ctrl+Shift+Enter in the two pages.
  3. "Ask the agent to clone it into ai/" there: once the clone is in place, the comment goes out by itself.

## stable/mac

No entries.
