# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **After an update that asks Chrome for more, a panel that is opened says so and has Load it** ([chrome-panel.md](chrome-panel.md)). At 3b45bfe it was blank (#88), which held the rest of what was checked there: the tab groups, the folder of a session started on a page, and a CLI left before its first prompt. By the agent, without the user:
  - With the extension in Chrome as it was before c95a7bb and the panel closed, start this AgentTerm and open the panel. It has the message and **Load it**. After that the extension is on, and the panel opened again shows a session, whose tab is in a group.
  - The tests: `npm test` and, in a copy adapted to run on Windows, `chrome-panel-update.mjs`.
- The README’s smaller screenshots, linked demo, section order and link examples can move with the changes above. They need no additional Windows checks.

## stable/mac

No entries.
